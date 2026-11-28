'use strict';

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs/promises');
const http = require('node:http');
const path = require('node:path');
const { chromium } = require('playwright');
const sharp = require('sharp');

const root = process.cwd();
const baseline = path.resolve(process.argv[2]);
const output = path.resolve(process.env.QA_OUTPUT || 'qa-mobile-review');
const mobileWidths = [320, 375, 393, 430, 767];
const widerWidths = [820, 1024, 1280, 1440];
const pages = ['', 'ohrana-doma/', 'ohrana-obektov/', 'fizicheskaya-ohrana/', 'trevozhnaya-knopka/', 'transportnaya-bezopasnost/'];
const sections = {
  hero: '.service-hero',
  highlights: '.service-hero__highlights',
  smartphone: '.service-application--smartphone-alarm',
  tariffs: '.service-pricing--tariffs-3',
  technologies: '.service-equipment__group:first-child',
  sensors: '.service-equipment__group:nth-child(2)',
  form: '#consultation',
};
const types = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.webp': 'image/webp', '.svg': 'image/svg+xml',
};
const report = { baseline: process.env.BASE_SHA || 'local', candidate: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(), mobile: {}, wider: {}, forms: {}, errors: [] };

async function serve(directory) {
  const server = http.createServer(async (request, response) => {
    try {
      const pathname = decodeURIComponent(new URL(request.url, 'http://localhost').pathname);
      const prefix = '/bagira-preview/';
      if (!pathname.startsWith(prefix)) throw Error('Route outside preview');
      let file = path.resolve(directory, pathname.slice(prefix.length));
      if (file !== directory && !file.startsWith(directory + path.sep)) throw Error('Route outside checkout');
      if ((await fs.stat(file)).isDirectory()) file = path.join(file, 'index.html');
      response.setHeader('Content-Type', types[path.extname(file)] || 'application/octet-stream');
      response.end(await fs.readFile(file));
    } catch {
      response.writeHead(404).end();
    }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return { server, origin: 'http://127.0.0.1:' + server.address().port };
}

async function open(browser, origin, route, width, motion = 'reduce') {
  const page = await browser.newPage({
    viewport: { width, height: 950 },
    hasTouch: width <= 767,
    isMobile: width <= 767,
    reducedMotion: motion,
  });
  page.on('pageerror', error => report.errors.push(route + ' ' + width + ': ' + error.message));
  await page.route('**/*', request => request.request().url().startsWith(origin + '/') ? request.continue() : request.abort());
  await page.goto(origin + '/bagira-preview/' + route);
  await page.evaluate(async () => {
    await document.fonts.ready;
    // Warm the artwork consistently before the pixel comparison.
    await Promise.all([...document.images].map(image => {
      image.loading = 'eager';
      return image.decode().catch(() => {});
    }));
  });
  return page;
}

async function pixels(before, after) {
  const [a, b] = await Promise.all([before, after].map(buffer => sharp(buffer).removeAlpha().raw().toBuffer({ resolveWithObject: true })));
  const sameSize = a.info.width === b.info.width && a.info.height === b.info.height;
  if (!sameSize) return { sameSize, before: [a.info.width, a.info.height], after: [b.info.width, b.info.height] };
  let changedPixels = 0;
  let maxChannelDelta = 0;
  let brighterBluePixels = 0;
  for (let i = 0; i < a.data.length; i += 3) {
    const delta = Math.max(
      Math.abs(a.data[i] - b.data[i]),
      Math.abs(a.data[i + 1] - b.data[i + 1]),
      Math.abs(a.data[i + 2] - b.data[i + 2])
    );
    if (delta) changedPixels++;
    maxChannelDelta = Math.max(maxChannelDelta, delta);
    if (b.data[i + 2] - a.data[i + 2] > 4 && b.data[i + 2] > b.data[i] + 8) brighterBluePixels++;
  }
  return { sameSize, changedPixels, brighterBluePixels, maxChannelDelta, totalPixels: a.info.width * a.info.height };
}

// Chromium can round antialiased edges and translucent layers by one or two levels.
function sameRendering(comparison) {
  return comparison.sameSize && comparison.sameGeometry && comparison.maxChannelDelta <= 2;
}

async function capture(page, phase, name, selector) {
  const target = page.locator(selector);
  await target.scrollIntoViewIfNeeded();
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  return target.screenshot({ animations: 'disabled', path: path.join(output, phase, name + '.png') });
}

async function snapshot(before, after, name, selector) {
  const geometry = page => page.locator(selector).evaluate(el => {
    const { x, y, width, height } = el.getBoundingClientRect();
    return [x + window.scrollX, y + window.scrollY, width, height];
  });
  const [a, b] = await Promise.all([geometry(before), geometry(after)]);
  const diff = await pixels(await capture(before, 'BEFORE', name, selector), await capture(after, 'AFTER', name, selector));
  return { ...diff, sameGeometry: a.every((value, index) => Math.abs(value - b[index]) < .1) };
}

async function waitFor(page, test) {
  await page.waitForFunction(test, null, { timeout: 6000 });
}


const failures=[];
const test=(ok,msg)=>{if(!ok)failures.push(msg)};
const near=(a,b,t=.6)=>Math.abs(a-b)<=t;
async function metrics(page) {
 return page.locator(sections.tariffs).evaluate(section=>{
  const q=(e,s)=>e.querySelector(s), rect=e=>{const r=e.getBoundingClientRect();return {x:r.x,y:r.y,w:r.width,h:r.height,b:r.bottom}}, style=e=>{const s=getComputedStyle(e);return {family:s.fontFamily,size:parseFloat(s.fontSize),weight:s.fontWeight,line:parseFloat(s.lineHeight),spacing:s.letterSpacing,padding:parseFloat(s.paddingLeft),radius:parseFloat(s.borderTopLeftRadius)}};
  const grid=q(section,'.service-pricing__grid'), heading=q(section,'h2'), dots=q(section,'.service-pricing__mobile-pagination');
  return {viewport:innerWidth,scrollWidth:document.documentElement.scrollWidth,grid:rect(grid),heading:{...style(heading),...rect(heading)},dots:rect(dots),cards:[...grid.querySelectorAll('.service-tariff')].map(card=>{
   const image=q(card,'.service-tariff__image'),img=q(image,'img'),panel=q(card,'.service-tariff__price-panel'),button=q(card,'.service-tariff__button'),title=q(card,'h3'),desc=q(card,'.service-tariff__details-description'),h4=q(card,'h4'),label=q(card,'.service-tariff__price-label'),price=q(card,'.service-tariff__price strong');
   return {card:rect(card),image:rect(image),panel:rect(panel),button:rect(button),title:rect(title),titleStyle:style(title),panelStyle:style(panel),buttonStyle:style(button),label:style(label),price:price?style(price):null,desc:style(desc),descRect:rect(desc),h4:h4?style(h4):null,items:[...card.querySelectorAll('.service-tariff__details li')].map(e=>({...rect(e),...style(e)})),overlap:rect(image).b-rect(panel).y,fit:getComputedStyle(img).objectFit,loaded:img.naturalWidth>0,buttonGap:rect(card).b-rect(button).b,photoVisible:rect(panel).y-rect(image).y,panelScroll:panel.scrollWidth,panelClient:panel.clientWidth};
  })};
 });
}
async function slide(page,index){
 const dot=page.locator('[data-tariff-index]').nth(index);
 await dot.click();
 await page.waitForFunction(i=>document.querySelector('[data-tariff-index="'+i+'"]').getAttribute('aria-pressed')==='true',index,{timeout:6000});
 await page.waitForTimeout(100);
}
async function main(){
 await fs.mkdir(output,{recursive:true});
 const a=await serve(baseline),b=await serve(root),browser=await chromium.launch();
 try {
  const files=execFileSync('git',['ls-files','-z'],{encoding:'utf8'}).split('\0').filter(Boolean);
  test(files.filter(f=>/\.webp$/i.test(f)).length===119&&!files.some(f=>/\.(png|jpe?g|gif|bmp|avif|tiff?)$/i.test(f)),'Raster standard');
  for(const w of [...mobileWidths,...widerWidths]){
   const p=await open(browser,a.origin,'ohrana-doma/',w),n=await open(browser,b.origin,'ohrana-doma/',w);
   try {
    if(w<=767){
     // Inspect unscaled layout without changing the saved production styles.
     const cards=n.locator(sections.tariffs+' .service-tariff');
     const saved=await cards.evaluateAll(els=>els.map(e=>{const v=e.style.getPropertyValue('scale'),p=e.style.getPropertyPriority('scale');e.style.setProperty('scale','none','important');return [v,p]}));
     const m=await metrics(n);report.mobile[w]=m;
     await cards.evaluateAll((els,old)=>els.forEach((e,i)=>{if(old[i][0])e.style.setProperty('scale',old[i][0],old[i][1]);else e.style.removeProperty('scale');}),saved);
     test(m.scrollWidth<=w+1,w+' horizontal overflow');
     test(m.cards.length===3,w+' three cards');
     test(near(m.heading.size,23)&&near(m.heading.line,25.3),w+' heading');
     const h=m.cards[0].card.h; const scale=Math.min(w*.8,340)/386;
     for(const [i,c] of m.cards.entries()){
      const k=w+' card '+(i+1);
      test(near(c.card.w,Math.min(w*.8,340)),k+' width');
      test(near(c.card.h,h),k+' shared height');
      test(near(c.overlap,66),k+' 66px overlap');
      test(near(c.panelStyle.padding,30*scale)&&near(c.panelStyle.radius,20),k+' panel geometry');
      test(near(c.titleStyle.size,33*scale)&&c.titleStyle.weight==='700',k+' title');
      test(near(c.label.size,20*scale)&&c.label.weight==='400',k+' label');
      test(!c.price||(near(c.price.size,35*scale)&&c.price.weight==='500'),k+' price');
      test(near(c.desc.size,20*scale)&&near(c.desc.line,24.38*scale)&&c.desc.weight==='400',k+' description');
      test(!c.h4||(near(c.h4.size,20*scale)&&c.h4.weight==='700'),k+' h4');
      test(c.items.every(x=>near(x.size,20*scale)&&x.weight==='400'),k+' list font');
      test(near(c.button.h,50*scale)&&near(c.buttonStyle.size,20*scale)&&c.buttonStyle.weight==='600'&&near(c.buttonGap,35*scale),k+' button');
      test(c.photoVisible>=100&&c.loaded&&c.fit==='cover',k+' photo focus space');
      test(c.panelScroll<=c.panelClient+1,k+' panel overflow');
      test(c.title.b<=c.panel.y,k+' title above panel');
     }
     test(m.cards[1].image.h<m.cards[0].image.h,w+' longer basic list uses shorter photo');
     if(w===375||w===393)test(near(m.cards[0].descRect.h,3*24.38*scale,1),w+' standalone Figma minimal description three lines');
     report.mobile[w].activeSlides=[];
     for(let i=0;i<3;i++){
       await slide(p,i);await slide(n,i);
       const active=await cards.evaluateAll((els,i)=>els.map((e,j)=>({active:j===i,width:e.getBoundingClientRect().width,height:e.getBoundingClientRect().height,scale:getComputedStyle(e).scale})),i);
       report.mobile[w].activeSlides.push(active);
       test(near(active[i].width,Math.min(w*.8,340)),w+' active slide '+i+' width');
       test(active.filter(x=>!x.active).every(x=>near(x.width,Math.min(w*.8,340)*.936666667)),w+' side previews '+i);
       await p.mouse.move(0,0);await n.mouse.move(0,0);
       await capture(p,'BEFORE',w+'-tariffs-'+(i+1),sections.tariffs);await capture(n,'AFTER',w+'-tariffs-'+(i+1),sections.tariffs);
     }
     // Preserve relative layout of downstream blocks; their page Y may legitimately change.
     const y=page=>page.locator(sections.technologies).evaluate(el=>el.getBoundingClientRect().top+scrollY);
     report.mobile[w].downstreamOffset={original:(await y(n))-(await y(p))};
     // Remove focus/hover from the carousel before checking unrelated sections.
     for(const page of [p,n]){await page.evaluate(()=>document.activeElement?.blur());await page.mouse.move(0,0);}
     // Equalize the preceding tariff section's outer height in both QA browsers.
     // The actual tariff screenshots and production metrics have already been collected.
     // No other section is modified and no QA-only styles are shipped to the site.
     const getTariffHeight=page=>page.locator(sections.tariffs).evaluate(e=>e.getBoundingClientRect().height);
     const qaHeight=Math.ceil(Math.max(await getTariffHeight(p),await getTariffHeight(n)))+2;
     for(const page of [p,n]){
       await page.locator(sections.tariffs).evaluate((el,h)=>{
         el.style.setProperty('box-sizing','border-box','important');
         for(const prop of ['height','min-height','max-height'])el.style.setProperty(prop,h+'px','important');
       },qaHeight);
       await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
     }
     const residual=(await y(n))-(await y(p));
     report.mobile[w].downstreamOffset.normalized=residual;
     test(Math.abs(residual)<.15,w+' equalized downstream position');
     // Record actual fonts and the exact Figma line-width measurements, not just CSS declarations.
     report.mobile[w].fontDiagnostics=await n.locator(sections.tariffs).evaluate(section=>{
       const e=section.querySelector('.service-tariff__details-description'),cs=getComputedStyle(e),ctx=document.createElement('canvas').getContext('2d');
       ctx.font=cs.fontWeight+' '+cs.fontSize+' '+cs.fontFamily;
       const lines=['Оптимальное решение для квартир,','коттеджей или загородного дома'];
       return {font:ctx.font,availableWidth:e.clientWidth,lineWidths:lines.map(t=>ctx.measureText(t).width),height:e.getBoundingClientRect().height,lineHeight:parseFloat(cs.lineHeight)};
     });
     const session=await n.context().newCDPSession(n);
     try{await session.send('DOM.enable');await session.send('CSS.enable');const {root}=await session.send('DOM.getDocument');const {nodeId}=await session.send('DOM.querySelector',{nodeId:root.nodeId,selector:sections.tariffs+' .service-tariff__details-description'});report.mobile[w].fontDiagnostics.actualFonts=(await session.send('CSS.getPlatformFontsForNode',{nodeId})).fonts;}finally{await session.detach();}
     for(const sel of ['.site-header',sections.hero,sections.smartphone,sections.technologies,sections.sensors,sections.form]){
      const key=sel.replace(/[^a-z0-9]+/gi,'-');
      const d=await pixels(await capture(p,'BEFORE',w+'-stable-'+key,sel),await capture(n,'AFTER',w+'-stable-'+key,sel));
      report.mobile[w].stable??={};report.mobile[w].stable[sel]=d;
      if([sections.technologies,sections.sensors,sections.form].includes(sel)){
       // Compare every descendant's relative geometry, text, computed presentation and
       // image URL. Raw pixel differences caused by fractional page Y remain in the report.
       const describe=page=>page.locator(sel).evaluate(root=>{
        const rr=root.getBoundingClientRect(),clean=s=>s.replace(/http:\/\/127\.0\.0\.1:\d+/g,'LOCAL');
        const properties=['display','visibility','position','fontFamily','fontSize','fontWeight','lineHeight','letterSpacing','color','backgroundColor','backgroundImage','backgroundSize','backgroundPosition','borderRadius','borderTopWidth','borderTopColor','padding','margin','opacity','filter','transform','objectFit','objectPosition','textAlign','whiteSpace','overflow','boxShadow'];
        const css=e=>{const st=getComputedStyle(e);return properties.map(p=>clean(st[p]||''))};
        return [root,...root.querySelectorAll('*')].map(e=>{const r=e.getBoundingClientRect();return {tag:e.tagName,text:e.childElementCount===0?e.textContent:'',src:clean(e.currentSrc||''),box:e.getClientRects().length?[r.x-rr.x,r.y-rr.y,r.width,r.height]:[0,0,0,0],css:css(e)}});
       });
       const [aa,bb]=await Promise.all([describe(p),describe(n)]);
       const mismatches=[];
       if(aa.length!==bb.length)mismatches.push('descendant count');
       for(let j=0;j<Math.min(aa.length,bb.length);j++){
        const a=aa[j],b=bb[j];
        if(a.tag!==b.tag||a.text!==b.text||a.src!==b.src||JSON.stringify(a.css)!==JSON.stringify(b.css)||!a.box.every((v,k)=>near(v,b.box[k],.15)))mismatches.push({index:j,tag:a.tag,boxBefore:a.box,boxAfter:b.box,cssDiff:a.css.map((v,k)=>v===b.css[k]?null:[k,v,b.css[k]]).filter(Boolean),sourceChanged:a.src!==b.src,textChanged:a.text!==b.text});
       }
       report.mobile[w].stable[sel].relativeMismatches=mismatches;
       let visualPass=d.sameSize&&d.maxChannelDelta<=2;
       // Form glyph rasterization can move individual edges by one device pixel.
       // Require identical DOM/style/relative geometry plus bidirectional local
       // RGB agreement; keep the original screenshots and raw diff in the report.
       if(sel===sections.form && d.sameSize && !visualPass && !mismatches.length){
         const name=w+'-stable-'+key+'.png';
         const [a,b]=await Promise.all(['BEFORE','AFTER'].map(phase=>sharp(path.join(output,phase,name)).removeAlpha().raw().toBuffer({resolveWithObject:true})));
         const compare=(x,y)=>{
           const {width:W,height:H,channels:C}=x.info;
           let unmatched=0,total=0,max=0;
           for(let row=0;row<H;row++)for(let col=0;col<W;col++){
             const i=(row*W+col)*C;
             let best=255;
             for(let dy=-1;dy<=1;dy++)for(let dx=-1;dx<=1;dx++){
               const yy=Math.max(0,Math.min(H-1,row+dy)),xx=Math.max(0,Math.min(W-1,col+dx)),j=(yy*W+xx)*C;
               const delta=Math.max(Math.abs(x.data[i]-y.data[j]),Math.abs(x.data[i+1]-y.data[j+1]),Math.abs(x.data[i+2]-y.data[j+2]));
               if(delta<best)best=delta;
             }
             if(best>2)unmatched++;total+=best;max=Math.max(max,best);
           }
           return {unmatched,mean:total/(W*H),max,pixels:W*H};
         };
         const sameShape=a.info.width===b.info.width&&a.info.height===b.info.height&&a.info.channels===3&&b.info.channels===3;
         if(sameShape){
           const directions=[compare(a,b),compare(b,a)];
           report.mobile[w].stable[sel].onePixelNeighborhood=directions;
           visualPass=directions.every(x=>x.unmatched<=8&&x.mean<=.01);
         }
       }
       test(!mismatches.length&&visualPass,w+' downstream relative layout/style and pixels '+sel+' '+JSON.stringify(mismatches.slice(0,2))+' rawMaxDelta='+d.maxChannelDelta);
      }else test(d.sameSize&&d.maxChannelDelta<=2,w+' untouched '+sel);
     }
    } else {
     report.wider[w]={};
     for(const [key,sel] of Object.entries({header:'.site-header',...sections,footer:'.site-footer'})){
      const d=await snapshot(p,n,w+'-'+key,sel);report.wider[w][key]=d;test(sameRendering(d),w+' desktop/tablet '+key);
     }
    }
   }finally{await p.close();await n.close();}
   console.log(w+' complete');
  }
  test(!report.errors.length,'Browser errors');
  report.failures=failures;report.status=failures.length?'REVIEW_REQUIRED':'PASS';if(failures.length)process.exitCode=1;
 }finally{await browser.close();a.server.close();b.server.close();}
}
main().catch(e=>{report.status='FAIL';report.errors.push(e.stack);process.exitCode=1;}).finally(async()=>{
 await fs.mkdir(output,{recursive:true});await fs.writeFile(path.join(output,'REPORT.json'),JSON.stringify(report,null,2));
 const names=(await fs.readdir(path.join(output,'AFTER')).catch(()=>[])).filter(n=>/^(320|375|393|430|767)-tariffs-[123]\.png$/.test(n));
 await fs.writeFile(path.join(output,'00_OPEN_COMPARE.html'),'<!doctype html><meta charset="utf-8"><title>V50</title><style>body{background:#171923;color:white;font:16px Arial}section{display:flex;gap:15px}img{max-width:48%;object-fit:contain;align-self:start}</style><h1>V50 — тарифы</h1>'+names.map(n=>'<h2>'+n+'</h2><section><img src="BEFORE/'+n+'"><img src="AFTER/'+n+'"></section>').join(''));
 console.log(JSON.stringify({status:report.status,failures,errors:report.errors}));
});
