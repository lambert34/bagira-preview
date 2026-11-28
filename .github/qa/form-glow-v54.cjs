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
const sel='#consultation';
async function geometry(page){return page.locator(sel).evaluate(el=>{const r=el.getBoundingClientRect();return [el,...el.querySelectorAll('.consultation__panel,h2,input,button,label,a')].map(e=>{const b=e.getBoundingClientRect();return {tag:e.tagName,text:e.textContent,box:[b.x-r.x,b.y-r.y,b.width,b.height]}})})}
async function main(){
 await fs.mkdir(output,{recursive:true});
 const a=await serve(baseline),b=await serve(root),browser=await chromium.launch();
 try{
  for(const route of pages){
   const name=route.replace('/','')||'home';
   report.forms[name]={};
   for(const w of [...mobileWidths,...widerWidths]){
    const p=await open(browser,a.origin,route,w),n=await open(browser,b.origin,route,w),key=name+'-'+w;
    try{
     const [g1,g2]=await Promise.all([geometry(p),geometry(n)]);
     test(JSON.stringify(g1)===JSON.stringify(g2),key+' form geometry/content unchanged');
     const d=await snapshot(p,n,key,sel),record=report.forms[name][w]={comparison:d};
     if(w<=767){
      const metrics=await n.locator(sel).evaluate(e=>{
       const anchor=e.querySelector('.bagira-v38-form-glow'),panel=e.querySelector('.consultation__panel'),content=e.querySelector('.consultation__content'),r=e.getBoundingClientRect(),p=panel.getBoundingClientRect(),a=anchor.getBoundingClientRect(),pseudo=getComputedStyle(anchor,'::before');
       return {panelTop:p.top-r.top,anchorY:a.top-p.top,anchorHeight:a.height,layer:pseudo.backgroundImage,anchorZ:getComputedStyle(anchor).zIndex,panelZ:getComputedStyle(panel).zIndex,top:parseFloat(pseudo.top),contentBackground:getComputedStyle(content).backgroundImage,contentBlur:getComputedStyle(content).backdropFilter,oldOverlay:getComputedStyle(panel,'::after').display};
      });
      record.metrics=metrics;
      test(metrics.layer.includes('form-mobile-v54.svg')&&metrics.anchorHeight===0&&Math.abs(metrics.anchorY)<1&&Number(metrics.anchorZ)<Number(metrics.panelZ)&&metrics.top===-80&&metrics.oldOverlay==='none'&&!metrics.contentBackground.includes('form-mobile-v53'),key+' layer behind panel '+JSON.stringify(metrics));
      // Capture real document context, including the margin before the section.
      const captureContext=async(page,phase)=>{
       const panel=page.locator(sel+' > .consultation__panel');
       await panel.evaluate(e=>{document.documentElement.style.scrollBehavior='auto';window.scrollTo(0,Math.max(0,Math.floor(e.getBoundingClientRect().top+scrollY)-90));});
       await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
       const box=await panel.boundingBox(),vp=page.viewportSize(),top=Math.floor(box.y)-80;
       if(top<0||top+80>vp.height)throw Error(key+' cannot capture exterior');
       const height=Math.min(vp.height-top,Math.ceil(box.height)+80);
       const raw=await page.screenshot({animations:'disabled'});
       const crop=await sharp(raw).extract({left:0,top,width:vp.width,height}).png().toBuffer();
       await fs.mkdir(path.join(output,phase),{recursive:true});await fs.writeFile(path.join(output,phase,key+'-context.png'),crop);
       return crop;
      };
      await captureContext(p,'BEFORE');
      const on=await captureContext(n,'AFTER');
      await n.locator(sel+' > .bagira-v38-form-glow').evaluate(e=>e.style.setProperty('visibility','hidden','important'));
      const off=await captureContext(n,'OFF');
      const info=await sharp(on).metadata();
      const area={left:0,top:5,width:Math.min(info.width,160),height:75};
      const [x,y]=await Promise.all([off,on].map(buf=>sharp(buf).extract(area).png().toBuffer()));
      const visible=await pixels(x,y);record.exterior=visible;
      test(visible.brighterBluePixels>=800&&visible.maxChannelDelta>=12,key+' exterior glow actually visible '+JSON.stringify(visible));
      await n.locator(sel+' > .bagira-v38-form-glow').evaluate(e=>e.style.removeProperty('visibility'));
      test(await n.locator(sel+' button[type=submit], '+sel+' input[type=submit]').first().isVisible(),key+' submit visible');
     }else{
      // CSS changes are exclusively max-width:767px. Verify full native
      // computed styles and exact geometry, permitting only <=1px glyph-edge
      // rasterization shifts in the form's consent text.
      const desc=page=>page.locator(sel).evaluate(el=>[el,...el.querySelectorAll('*')].map(e=>{
       const props=['display','visibility','backgroundColor','backgroundImage','color','fontFamily','fontSize','fontWeight','lineHeight','padding','margin','borderRadius','opacity','filter','backdropFilter','position','zIndex'];
       const clean=x=>x.replace(/http:\/\/127\.0\.0\.1:\d+/g,'LOCAL');
       return [e.tagName,...['','::before','::after'].flatMap(p=>{const c=getComputedStyle(e,p||null);return props.map(k=>clean(c[k]||''))})];
      }));
      const [sa,sb]=await Promise.all([desc(p),desc(n)]);
      let pass=sameRendering(d);
      if(!pass&&d.sameSize&&d.sameGeometry&&JSON.stringify(sa)===JSON.stringify(sb)){
       const [x,y]=await Promise.all(['BEFORE','AFTER'].map(phase=>sharp(path.join(output,phase,key+'.png')).removeAlpha().raw().toBuffer({resolveWithObject:true})));
       const compare=(a,b)=>{const W=a.info.width,H=a.info.height;let unmatched=0,total=0;
        for(let row=0;row<H;row++)for(let col=0;col<W;col++){
         const i=(row*W+col)*3;let best=255;
         for(let dy=-1;dy<=1;dy++)for(let dx=-1;dx<=1;dx++){const j=(Math.max(0,Math.min(H-1,row+dy))*W+Math.max(0,Math.min(W-1,col+dx)))*3;best=Math.min(best,Math.max(...[0,1,2].map(c=>Math.abs(a.data[i+c]-b.data[j+c]))));}
         if(best>2)unmatched++;total+=best;
        }return {unmatched,mean:total/(W*H)};
       };
       const a=compare(x,y),b=compare(y,x);record.neighborhood=[a,b];pass=[a,b].every(v=>v.unmatched<=8&&v.mean<=.01);
      }
      test(pass&&JSON.stringify(sa)===JSON.stringify(sb),key+' desktop/tablet unchanged');
     }
    }finally{await p.close();await n.close();}
   }
   console.log(name+' complete');
  }
  test(!report.errors.length,'browser errors');
 }finally{await browser.close();a.server.close();b.server.close();}
}
main().catch(e=>{report.errors.push(e.stack);failures.push(e.message)}).finally(async()=>{report.failures=failures;report.status=failures.length?'REVIEW_REQUIRED':'PASS';await fs.mkdir(output,{recursive:true});await fs.writeFile(path.join(output,'REPORT.json'),JSON.stringify(report,null,2));console.log(JSON.stringify({status:report.status,failures,errors:report.errors}));if(failures.length)process.exitCode=1;});
