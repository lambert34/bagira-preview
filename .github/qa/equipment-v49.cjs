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
const near=(a,b,t=.7)=>Math.abs(a-b)<=t;
const group=sections.technologies;
async function describe(page,selector){
 return page.locator(selector).evaluate(root=>{
  const rr=root.getBoundingClientRect(),clean=s=>s.replace(/http:\/\/127\.0\.0\.1:\d+/g,'LOCAL');
  const props=['display','visibility','position','fontFamily','fontSize','fontWeight','lineHeight','letterSpacing','color','backgroundColor','backgroundImage','backgroundSize','backgroundPosition','borderRadius','borderTopWidth','borderTopColor','padding','margin','opacity','filter','transform','objectFit','objectPosition','textAlign','whiteSpace','overflow','boxShadow'];
  const css=(e,pseudo)=>{const s=getComputedStyle(e,pseudo);return props.map(p=>clean(s[p]||''))};
  return [root,...root.querySelectorAll('*')].map(e=>{const r=e.getBoundingClientRect();return {tag:e.tagName,text:e.childElementCount===0?e.textContent:'',src:clean(e.currentSrc||''),box:e.getClientRects().length?[r.x-rr.x,r.y-rr.y,r.width,r.height]:[0,0,0,0],css:css(e),before:css(e,'::before'),after:css(e,'::after')}});
 });
}
async function checkStable(p,n,w,sel){
 const a=await describe(p,sel),b=await describe(n,sel);
 const same=a.length===b.length&&a.every((v,i)=>{const z=b[i];return v.tag===z.tag&&v.text===z.text&&v.src===z.src&&JSON.stringify(v.css)===JSON.stringify(z.css)&&JSON.stringify(v.before)===JSON.stringify(z.before)&&JSON.stringify(v.after)===JSON.stringify(z.after)&&v.box.every((x,j)=>near(x,z.box[j],.15))});
 test(same,w+' unchanged '+sel);
}
async function checkMobile(p,n,w){
 const data=await n.locator(group).evaluate(root=>{
  const rect=e=>{const r=e.getBoundingClientRect();return {x:r.x,y:r.y,w:r.width,h:r.height,b:r.bottom}};
  const st=e=>{const s=getComputedStyle(e);return {family:s.fontFamily,size:parseFloat(s.fontSize),weight:s.fontWeight,line:parseFloat(s.lineHeight),color:s.color}};
  const g=root.querySelector('.service-equipment__grid'),h=root.querySelector('h2'),more=root.querySelector('.service-equipment__more'),cards=[...g.children];
  return {viewport:innerWidth,scrollWidth:document.documentElement.scrollWidth,grid:rect(g),gap:parseFloat(getComputedStyle(g).rowGap),heading:st(h),headingRect:rect(h),more:rect(more),visible:cards.filter(e=>e.getClientRects().length).length,firstOpen:cards[0].querySelector('button').getAttribute('aria-pressed'),cards:cards.map(e=>{const t=e.querySelector('.service-equipment__face--front h3'),b=e.querySelector('.service-equipment__flip-toggle'),ps=getComputedStyle(b,'::after');return {r:rect(e),title:st(t),radius:parseFloat(getComputedStyle(e).borderRadius),arrow:[parseFloat(ps.width),parseFloat(ps.height),ps.backgroundImage],art:e.querySelector('img').currentSrc}})};
 });
 report.mobile[w]=data;
 test(data.scrollWidth<=w+1,w+' no horizontal overflow');
 test(near(data.grid.w,w-30)&&near(data.grid.x,15)&&near(data.gap,15),w+' grid width/margins/gap');
 test(near(data.heading.size,23)&&near(data.heading.line,25.3)&&data.heading.weight==='700',w+' heading typography');
 test(data.cards.length===8&&data.visible===5&&data.firstOpen==='true',w+' eight devices/five shown/first open');
 test(near(data.more.h,50),w+' more button height');
 for(let i=0;i<5;i++){const c=data.cards[i];test(near(c.r.h,w<=340?148:128)&&near(c.radius,20)&&near(c.title.size,16)&&near(c.title.line,19.504)&&c.title.weight==='600'&&near(c.arrow[0],27)&&near(c.arrow[1],27)&&c.arrow[2].includes('equipment-flip.svg'),w+' front card '+i);}
 await capture(p,'BEFORE',w+'-technologies',group);await capture(n,'AFTER',w+'-technologies',group);
 const cards=n.locator(group+' .service-equipment__item'), more=n.locator(group+' .service-equipment__more');
 await more.click();test(await more.getAttribute('aria-expanded')==='true',w+' reveal all');
 data.active=[];
 for(let i=0;i<8;i++){
  const card=cards.nth(i),toggle=card.locator('button.service-equipment__flip-toggle');
  if(await toggle.getAttribute('aria-pressed')!=='true')await toggle.click();
  await n.waitForTimeout(70);
  const a=await card.evaluate(e=>{
   const f=e.querySelector('.service-equipment__face--back'),p=f.querySelector('.service-equipment__item-text p'),s=getComputedStyle(p),art=getComputedStyle(f,'::after'),r=p.getBoundingClientRect(),b=e.getBoundingClientRect();
   return {pressed:e.querySelector('button').getAttribute('aria-pressed'),visible:f.getAttribute('aria-hidden')==='false',font:s.fontFamily,size:parseFloat(s.fontSize),weight:s.fontWeight,line:parseFloat(s.lineHeight),color:s.color,filter:art.filter,opacity:parseFloat(art.opacity),art:art.backgroundImage,inside:r.top>=b.top-1&&r.bottom<=b.bottom+1&&r.left>=b.left-1&&r.right<=b.right+1,x:r.left-b.left,y:r.top-b.top};
  });
  data.active.push(a);
  test(a.pressed==='true'&&a.visible&&a.inside&&near(a.size,14)&&near(a.line,17.066)&&a.weight==='400'&&a.font.includes('Montserrat')&&a.color==='rgb(255, 255, 255)'&&a.filter==='blur(2px)'&&near(a.opacity,.24,.02)&&a.art.includes('.webp'),w+' active '+i+' '+JSON.stringify(a));
  if(w===375||w===393)await capture(n,'AFTER',w+'-active-'+(i+1),group+' .service-equipment__item:nth-child('+(i+1)+')');
  await toggle.click();test(await toggle.getAttribute('aria-pressed')==='false',w+' close '+i);
 }
 if(w===375||w===393)await capture(n,'AFTER',w+'-all-closed',group);
 await more.click();test(await more.getAttribute('aria-expanded')==='false',w+' collapse');
 // Only unrelated sections: compare relative layout and computed pseudo-elements,
 // independent of the change in vertical document flow.
 for(const sel of ['.site-header',sections.hero,sections.highlights,sections.smartphone,sections.tariffs,sections.sensors,sections.form]){
  await checkStable(p,n,w,sel);
 }
}
async function main(){
 await fs.mkdir(output,{recursive:true});
 const a=await serve(baseline),b=await serve(root),browser=await chromium.launch();
 try{
  const files=execFileSync('git',['ls-files','-z'],{encoding:'utf8'}).split('\0').filter(Boolean);
  test(files.filter(f=>/\.webp$/i.test(f)).length===119&&!files.some(f=>/\.(png|jpe?g|gif|bmp|avif|tiff?)$/i.test(f)),'Raster standard');
  const changed=execFileSync('git',['diff','--name-only',process.env.BASE_SHA||'HEAD'],{encoding:'utf8'}).trim().split('\n');
  test(changed.every(x=>['ohrana-doma/index.html','wp-content/themes/bagira/assets/css/bagira-home-mobile-review.css','.github/qa/equipment-v49.cjs','.github/workflows/bagira-mobile-review.yml'].includes(x)),'Allowed changed files');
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
  test(!report.errors.length,'Browser errors');report.failures=failures;report.status=failures.length?'REVIEW_REQUIRED':'PASS';if(failures.length)process.exitCode=1;
 }finally{await browser.close();a.server.close();b.server.close();}
}
main().catch(e=>{report.status='FAIL';report.errors.push(e.stack);process.exitCode=1;}).finally(async()=>{
 await fs.mkdir(output,{recursive:true});await fs.writeFile(path.join(output,'REPORT.json'),JSON.stringify(report,null,2));
 const names=(await fs.readdir(path.join(output,'AFTER')).catch(()=>[])).filter(n=>/^(375|393)-(technologies|active-\d+|all-closed)\.png$/.test(n));
 await fs.writeFile(path.join(output,'00_OPEN_COMPARE.html'),'<!doctype html><meta charset="utf-8"><title>V49</title><style>body{background:#171923;color:white;font:16px Arial}section{display:flex;gap:15px}img{max-width:48%;object-fit:contain;align-self:start}</style><h1>V49 — технологии</h1>'+names.map(n=>'<h2>'+n+'</h2><section>'+(n.endsWith('technologies.png')?'<img src="BEFORE/'+n+'">':'')+'<img src="AFTER/'+n+'"></section>').join(''));
 console.log(JSON.stringify({status:report.status,failures,errors:report.errors}));
});
