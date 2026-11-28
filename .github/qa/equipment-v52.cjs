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




const failures=[],auditFindings=[];
const artBoxes=[[69,102,260,13],[81,114,254,10],[131,112,244,7],[80,106,255,12],[257,192.198974609375,125,-27.5830078125],[118.14,93.06,216.86,17.47],[103.62,110.88,230.38,8.56],[66,105.6,269,11.2],[114.84,101.64,220.16,13.18],[75.24,98.34,259.76,14.83],[128,128,227,0],[67.98,106.92,267.02,10.54]];
const test=(ok,msg)=>{if(!ok)failures.push(msg)};
const near=(a,b,t=.7)=>Math.abs(a-b)<=t;
const equipment='#home-security-equipment';
const group=i=>equipment+' .service-equipment__group:nth-child('+i+')';
const cardsSel=equipment+' .service-equipment__item';
const props=['display','visibility','position','fontFamily','fontSize','fontWeight','lineHeight','letterSpacing','color','backgroundColor','backgroundImage','backgroundSize','backgroundPosition','borderRadius','borderTopWidth','borderTopColor','padding','margin','opacity','filter','transform','objectFit','objectPosition','textAlign','whiteSpace','overflow','boxShadow'];
async function describe(page,selector){
 return page.locator(selector).evaluate((root,props)=>{
  const rr=root.getBoundingClientRect(),clean=s=>s.replace(/http:\/\/127\.0\.0\.1:\d+/g,'LOCAL');
  const css=(e,pseudo)=>{const s=getComputedStyle(e,pseudo);return props.map(p=>clean(s[p]||''))};
  return [root,...root.querySelectorAll('*')].map(e=>{const r=e.getBoundingClientRect();return {tag:e.tagName,text:e.childElementCount===0?e.textContent:'',src:clean(e.currentSrc||''),box:e.getClientRects().length?[r.x-rr.x,r.y-rr.y,r.width,r.height]:[0,0,0,0],css:css(e),before:css(e,'::before'),after:css(e,'::after')}});
 },props);
}
async function checkStable(p,n,w,sel){
 const a=await describe(p,sel),b=await describe(n,sel);const bad=[]; // Chromium may serialize resolved auto margins differently despite identical relative boxes; retain actual geometry guard.
 if(a.length!==b.length)bad.push('node count');
 for(let i=0;i<Math.min(a.length,b.length);i++){const x=a[i],y=b[i];const sameBox=x.box.every((v,k)=>near(v,y.box[k],.2));const sameCSS=['css','before','after'].every(k=>x[k].every((v,j)=>v===y[k][j]||(k==='css'&&props[j]==='margin'&&sameBox&&x.tag==='DIV')));if(x.tag!==y.tag||x.text!==y.text||x.src!==y.src||!sameBox||!sameCSS)bad.push({i,tag:x.tag,boxA:x.box,boxB:y.box,styles:['css','before','after'].flatMap(k=>x[k].map((v,j)=>v===y[k][j]?null:[k,props[j],v,y[k][j]]).filter(Boolean))});}
 report.mobile[w].unchanged??={};report.mobile[w].unchanged[sel]=bad;
 test(!bad.length,w+' unaffected '+sel+' '+JSON.stringify(bad.slice(0,2)));
}
async function actualFont(page,selector){
 const session=await page.context().newCDPSession(page);
 try{await session.send('DOM.enable');await session.send('CSS.enable');const {root}=await session.send('DOM.getDocument');const {nodeId}=await session.send('DOM.querySelector',{nodeId:root.nodeId,selector});return (await session.send('CSS.getPlatformFontsForNode',{nodeId})).fonts;}finally{await session.detach();}
}
async function audit(page,w){
 const data=await page.evaluate(()=>{
  const q=(s)=>document.querySelector(s),all=s=>[...document.querySelectorAll(s)],st=e=>getComputedStyle(e),r=e=>e.getBoundingClientRect(),font=e=>({family:st(e).fontFamily,size:parseFloat(st(e).fontSize),weight:st(e).fontWeight,line:parseFloat(st(e).lineHeight)});
  const header=q('.site-header'),hero=q('.service-hero'),high=q('.service-hero__highlights'),app=q('.service-application--smartphone-alarm'),tariff=q('.service-pricing--tariffs-3'),form=q('#consultation > .consultation__panel');
  return {
    header:{width:r(header).width,height:r(header).height,visibleTel:all('.site-header a[href^="tel:"]').filter(e=>e.getClientRects().length&&st(e).visibility!=='hidden').map(e=>({text:e.innerText,href:e.getAttribute('href')}))},
    hero:{layers:[...hero.querySelectorAll('*')].flatMap(e=>['::before','::after'].map(p=>{const s=getComputedStyle(e,p);return {p,asset:s.backgroundImage,width:s.width,opacity:s.opacity}})).filter(o=>/hero-mobile/.test(o.asset)),overflow:document.documentElement.scrollWidth},
    highlights:{count:high.children.length,align:st(high).alignItems,heights:[...high.children].map(e=>r(e).height),scrollWidth:high.scrollWidth,clientWidth:high.clientWidth},
    app:{features:all('.service-application--smartphone-alarm .service-application__features li').map(e=>({text:e.innerText,font:font(e)})),phones:all('.service-application--smartphone-alarm :is(.service-application__image,.service-application__secondary-image)').map(e=>({width:r(e).width,parent:e.offsetParent.clientWidth,ratio:r(e).width/e.offsetParent.clientWidth})),heading:font(app.querySelector('h2')),body:font(app.querySelector('.service-application__text p'))},
    tariffs:[...tariff.querySelectorAll('.service-tariff')].map(e=>{const panel=e.querySelector('.service-tariff__price-panel'),img=e.querySelector('.service-tariff__image'),btn=e.querySelector('.service-tariff__button');return {width:e.offsetWidth,height:e.offsetHeight,overlap:img.offsetTop+img.offsetHeight-panel.offsetTop,photoVisible:panel.offsetTop-img.offsetTop,title:font(e.querySelector('h3')),label:font(e.querySelector('.service-tariff__price-label')),description:font(e.querySelector('.service-tariff__details-description')),button:font(btn),padding:st(panel).padding}}),
    form:{layer:getComputedStyle(form,'::after').backgroundImage,opacity:getComputedStyle(form,'::after').opacity,width:getComputedStyle(form,'::after').width,pointerEvents:getComputedStyle(form,'::after').pointerEvents}
  };
 });
 const note=(ok,label)=>{if(!ok)auditFindings.push(w+' '+label)};
 note(data.header.visibleTel.length===1,'header visible phone count');
 note(data.hero.layers.length>0,'hero glow layer');
 note(data.highlights.count===3&&data.highlights.align==='flex-start'&&Math.max(...data.highlights.heights)-Math.min(...data.highlights.heights)>12,'natural highlight heights');
 note(data.app.features.length===6&&data.app.phones.length===2&&data.app.phones.every(x=>near(x.ratio,.6,.015))&&data.app.heading.size===23&&data.app.body.size===14,'smartphone content/60%/font sizes');
 const scale=Math.min(w*.8,340)/386;
 note(data.tariffs.length===3&&new Set(data.tariffs.map(x=>x.height)).size===1&&data.tariffs.every(x=>near(x.title.size,33*scale)&&near(x.description.size,20*scale)&&near(x.label.size,20*scale)&&x.overlap>=64&&x.photoVisible>=98),'approved V50 tariff geometry/typography');
 note(/form-mobile\.svg/.test(data.form.layer)&&data.form.pointerEvents==='none','form glow');
 return data;
}
async function cardMetrics(card){
 return card.evaluate(e=>{
  const q=s=>e.querySelector(s),rect=x=>{const r=x.getBoundingClientRect();return {x:r.x,y:r.y,w:r.width,h:r.height,b:r.bottom,right:r.right}},f=x=>{const s=getComputedStyle(x);return {family:s.fontFamily,size:parseFloat(s.fontSize),weight:s.fontWeight,line:parseFloat(s.lineHeight),color:s.color,display:s.display,visibility:s.visibility,opacity:s.opacity,z:s.zIndex}};
  const fr=q('.service-equipment__face--front'),ba=q('.service-equipment__face--back'),title=fr.querySelector('h3'),desc=ba.querySelector('.service-equipment__item-text p'),img=q('img'),t=q('.service-equipment__flip-toggle'),ps=getComputedStyle(t,'::after'),art=getComputedStyle(ba,'::after'),r=rect(e),dr=rect(desc),tr=rect(title),ir=rect(img);
  return {r,pressed:t.getAttribute('aria-pressed'),backHidden:ba.getAttribute('aria-hidden'),title:f(title),desc:f(desc),front:f(fr),back:f(ba),titleRect:tr,descRect:dr,descX:dr.x-r.x,descY:dr.y-r.y,titleX:tr.x-r.x,radius:parseFloat(getComputedStyle(e).borderRadius),arrow:[parseFloat(ps.width),parseFloat(ps.height),ps.backgroundImage],art:{filter:art.filter,opacity:parseFloat(art.opacity),url:art.backgroundImage,z:art.zIndex,width:art.width,height:art.height,top:art.top,right:art.right,backgroundSize:art.backgroundSize},source:img.currentSrc,loaded:img.naturalWidth>0,fit:getComputedStyle(img).objectFit,imgRect:ir,inside:dr.y>=r.y-1&&dr.b<=r.b+1&&dr.x>=r.x-1&&dr.right<=r.right+1,titleInside:tr.y>=r.y-1&&tr.b<=r.b+1&&tr.x>=r.x-1&&tr.right<=r.right+1};
 });
}
async function checkMobile(p,n,w){
 report.mobile[w]={audit:await audit(n,w)};
 const data=report.mobile[w];
 test(data.audit.hero.overflow<=w+1,w+' no horizontal overflow');
 // Compare unrelated blocks before touching any carousel or flip control.
 for(const sel of ['.site-header',sections.hero,sections.highlights,sections.smartphone,sections.tariffs,sections.form])await checkStable(p,n,w,sel);
 if(w===393)for(const [key,sel] of Object.entries({header:'.site-header',hero:sections.hero,highlights:sections.highlights,smartphone:sections.smartphone,tariffs:sections.tariffs,form:sections.form})){
   const d=await pixels(await capture(p,'BEFORE',w+'-audit-'+key,sel),await capture(n,'AFTER',w+'-audit-'+key,sel));data.unchanged[key+'Pixels']=d;
 }
 data.groups=[];
 for(let i=1;i<=2;i++){
  const g=group(i),loc=n.locator(g),cards=loc.locator('.service-equipment__item');
  const initial=await loc.evaluate(e=>{const gr=e.querySelector('.service-equipment__grid'),h=e.querySelector('h2'),r=gr.getBoundingClientRect(),s=getComputedStyle(h);return {width:r.width,x:r.x,gap:parseFloat(getComputedStyle(gr).rowGap),heading:{size:parseFloat(s.fontSize),line:parseFloat(s.lineHeight),weight:s.fontWeight},count:gr.children.length,visible:[...gr.children].filter(x=>x.getClientRects().length).length,first:gr.querySelector('button').getAttribute('aria-pressed')}});
  test(near(initial.width,w-30)&&near(initial.x,15)&&near(initial.gap,15),w+' group '+i+' width/gap');
  test(initial.heading.size===23&&near(initial.heading.line,25.3)&&initial.heading.weight==='700',w+' group '+i+' heading');
  test(initial.count===(i===1?8:4)&&initial.visible===(i===1?5:4)&&initial.first===(i===1?'true':'false'),w+' group '+i+' initial');
  const result={initial,cards:[]};data.groups.push(result);
  if(w===375||w===393){await capture(p,'BEFORE',w+'-group-'+i,g);await capture(n,'AFTER',w+'-group-'+i,g);}
  if(i===1){const more=loc.locator('.service-equipment__more');test(near((await more.boundingBox()).height,50),w+' more height');await more.tap();test(await more.getAttribute('aria-expanded')==='true',w+' expand');}
  for(let j=0;j<initial.count;j++){
   const card=cards.nth(j),toggle=card.locator('.service-equipment__flip-toggle'),key=w+' group '+i+' card '+(j+1);
   if(await toggle.getAttribute('aria-pressed')==='true')await toggle.tap();
   await n.mouse.move(0,0);await n.waitForTimeout(220);
   const front=await cardMetrics(card);
   test(front.pressed==='false'&&front.backHidden==='true'&&front.titleInside&&near(front.title.size,16)&&front.title.weight==='600'&&near(front.title.line,19.504)&&front.loaded&&front.source.endsWith('.webp')&&front.fit==='fill'&&near(front.r.h,w<=340?148:128)&&near(front.radius,20)&&near(front.arrow[0],27)&&near(front.arrow[1],27)&&front.arrow[2].includes('equipment-flip.svg'),key+' front '+JSON.stringify(front));
   if(w===393)await capture(n,'AFTER',w+'-g'+i+'-card-'+(j+1)+'-front',g+' .service-equipment__item:nth-child('+(j+1)+')');
   await toggle.tap();await n.mouse.move(0,0);await n.waitForTimeout(220);
   const back=await cardMetrics(card);
   test(back.pressed==='true'&&back.backHidden==='false'&&back.inside&&near(back.descX,15)&&near(back.descY,15)&&near(back.desc.size,14)&&near(back.desc.line,17.066)&&back.desc.weight==='400'&&back.desc.color==='rgb(255, 255, 255)'&&back.art.filter==='blur(1px)'&&near(back.art.opacity,.34,.02)&&back.art.url.includes('.webp')&&back.art.url.includes(front.source.split('/').at(-1))&&Number(back.desc.z)>Number(back.art.z),key+' active '+JSON.stringify(back));
   // Verify that each active art URL actually loads, not merely appears in CSS.
   const [aw,ah,ax,ay]=artBoxes[(i===1?0:8)+j];
   const offset=w<=340?10:0;
   const expectedRight=345-ax-aw;
   const actualRight=front.r.right-front.imgRect.right;
   test(near(front.imgRect.w,aw,.3)&&near(front.imgRect.h,ah,.3)&&near(actualRight,expectedRight,.3)&&near(front.imgRect.y-front.r.y,ay+offset,.3),key+' Figma front bounds '+JSON.stringify(front.imgRect));
   test(near(parseFloat(back.art.width),aw,.3)&&near(parseFloat(back.art.height),ah,.3)&&near(parseFloat(back.art.right)+1,expectedRight,.3)&&near(parseFloat(back.art.top)+1,ay+offset,.3)&&back.art.backgroundSize==='100% 100%',key+' same active artwork bounds '+JSON.stringify(back.art));
   const url=back.art.url.match(/^url\("?(.*?)"?\)$/)?.[1];
   test(!!url&&await n.evaluate(async src=>{try{const img=new Image();img.src=src;await img.decode();return img.naturalWidth>0;}catch{return false;}},url),key+' active art loads');
   const fonts=w===393?await actualFont(n,g+' .service-equipment__item:nth-child('+(j+1)+') .service-equipment__item-text p'):null;
   if(fonts)test(fonts.some(f=>f.isCustomFont&&/Montserrat/i.test(f.familyName)&&f.glyphCount>0),key+' actual font');
   result.cards.push({front,back,fonts});
   if(w===393)await capture(n,'AFTER',w+'-g'+i+'-card-'+(j+1)+'-active',g+' .service-equipment__item:nth-child('+(j+1)+')');
   await toggle.tap();test(await toggle.getAttribute('aria-pressed')==='false',key+' close');
  }
  if(i===1){const more=loc.locator('.service-equipment__more');await more.tap();test(await more.getAttribute('aria-expanded')==='false',w+' collapse');}
 }
}
async function auditOtherPages(browser,origin){
 for(const route of [...pages,'politika-konfidencialnosti/','soglasie-na-obrabotku-personalnyh-dannyh/']){
  const p=await open(browser,origin,route,393),name=route.replace('/','')||'home';
  try{
   const hdr=await p.locator('.site-header').evaluate(e=>({height:e.getBoundingClientRect().height,phones:[...e.querySelectorAll('a[href^="tel:"]')].filter(a=>a.getClientRects().length&&getComputedStyle(a).visibility!=='hidden').map(a=>a.innerText)}));
   report.forms[name]={header:hdr};
   await capture(p,'AFTER','393-global-header-'+name,'.site-header');
   if(hdr.phones.length!==1)auditFindings.push(name+' visible header phone count');
   if(await p.locator('#consultation > .consultation__panel').count()){
    const glow=await p.locator('#consultation > .consultation__panel').evaluate(e=>{const s=getComputedStyle(e,'::after');return {asset:s.backgroundImage,opacity:s.opacity,width:s.width,pointerEvents:s.pointerEvents}});
    report.forms[name].glow=glow;
    if(!/form-mobile\.svg/.test(glow.asset)||glow.pointerEvents!=='none')auditFindings.push(name+' form glow');
    await capture(p,'AFTER','393-global-form-'+name,'#consultation');
   }
  }finally{await p.close();}
 }
}
async function main(){
 await fs.mkdir(output,{recursive:true});
 const a=await serve(baseline),b=await serve(root),browser=await chromium.launch();
 try{
  const files=execFileSync('git',['ls-files','-z'],{encoding:'utf8'}).split('\0').filter(Boolean);
  test(files.filter(f=>/\.webp$/i.test(f)).length===119&&!files.some(f=>/\.(png|jpe?g|gif|bmp|avif|tiff?)$/i.test(f)),'Raster standard');
  const changed=execFileSync('git',['diff','--name-only',process.env.BASE_SHA||'HEAD'],{encoding:'utf8'}).trim().split('\n');
  test(changed.every(x=>['ohrana-doma/index.html','wp-content/themes/bagira/assets/css/bagira-home-mobile-review.css','.github/qa/equipment-v52.cjs','.github/workflows/bagira-mobile-review.yml'].includes(x)),'Allowed changed files');
  for(const w of [...mobileWidths,...widerWidths]){
   const p=await open(browser,a.origin,'ohrana-doma/',w),n=await open(browser,b.origin,'ohrana-doma/',w);
   try{
    if(w<=767)await checkMobile(p,n,w);
    else{
     report.wider[w]={};
     for(const [key,sel] of Object.entries({header:'.site-header',...sections,footer:'.site-footer'})){
       const d=await snapshot(p,n,w+'-'+key,sel);report.wider[w][key]=d;test(sameRendering(d),w+' unchanged '+key);
     }
    }
   }finally{await p.close();await n.close();}
   console.log(w+' complete');
  }
  await auditOtherPages(browser,b.origin);
  test(!report.errors.length,'Browser errors');report.failures=failures;report.auditFindings=auditFindings;report.status=failures.length?'REVIEW_REQUIRED':'PASS';if(failures.length)process.exitCode=1;
 }finally{await browser.close();a.server.close();b.server.close();}
}
main().catch(e=>{report.status='FAIL';report.errors.push(e.stack);process.exitCode=1;}).finally(async()=>{
 await fs.mkdir(output,{recursive:true});await fs.writeFile(path.join(output,'REPORT.json'),JSON.stringify(report,null,2));
 const names=(await fs.readdir(path.join(output,'AFTER')).catch(()=>[])).filter(n=>/^(375|393)-/.test(n));
 await fs.writeFile(path.join(output,'00_OPEN_COMPARE.html'),'<!doctype html><meta charset="utf-8"><title>V52</title><style>body{background:#171923;color:white;font:16px Arial}section{display:flex;gap:15px}img{max-width:48%;object-fit:contain;align-self:start}</style><h1>V52 — оборудование и повторный аудит</h1>'+names.map(n=>'<h2>'+n+'</h2><section>'+(/-group-|-audit-/.test(n)?'<img src="BEFORE/'+n+'">':'')+'<img src="AFTER/'+n+'"></section>').join(''));
 console.log(JSON.stringify({status:report.status,failures:failures.map(s=>s.slice(0,400)),auditFindings,errors:report.errors}));
});
