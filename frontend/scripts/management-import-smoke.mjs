// Exact exported-file import checks; never starts camera capture or logs payloads.
import {createRequire} from 'node:module';
const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE||'playwright');
const origin=process.env.SMOKE_ORIGIN,yaml=process.env.SMOKE_YAML,env=process.env.SMOKE_ENV;
if(!origin||!yaml||!env)throw Error('Set isolated SMOKE_ORIGIN and exact SMOKE_YAML/SMOKE_ENV files');
const browser=await chromium.launch();
try{
 const page=await browser.newPage({ignoreHTTPSErrors:true});await page.goto(origin);
 const catalog=await page.evaluate(()=>fetch('/api/cameras').then(r=>r.json()));
 if(!catalog.cameras.length)throw Error('Expected persisted camera catalog');
 const click=name=>page.getByRole('button',{name,exact:true}).click();
 const files=()=>page.getByLabel('Exported connection files');
 const open=async()=>{await click('Add camera');await page.getByRole('radio',{name:/Mac running the Camstream app/}).check();await click('Continue')};
 const cancel=async()=>{page.once('dialog',dialog=>dialog.accept());await click('Cancel');await page.waitForURL(url=>!url.pathname.startsWith('/add'))};
 // Intercept the response, not the upload: request replay omits Chromium's files.
 const cdp=await page.context().newCDPSession(page);let responses=0,status;
 await cdp.send('Fetch.enable',{patterns:[{urlPattern:'*/api/camera-drafts/import',requestStage:'Response'}]});
 cdp.on('Fetch.requestPaused',async event=>{responses++;status=event.responseStatusCode;await cdp.send('Fetch.failRequest',{requestId:event.requestId,errorReason:'Aborted'})});
 await open();await files().setInputFiles([yaml,env]);await click('Read connection files');
 await page.getByRole('button',{name:'Check connection',exact:true}).waitFor();
 if(responses!==1||status!==200)throw Error('Lost import did not recover one successful request');
 if(!await page.getByText(/Leave both fields blank/).count())throw Error('Imported credentials missing');
 await cancel();await cdp.send('Fetch.disable');
 await open();await files().setInputFiles(yaml);await click('Read connection files');
 const password=page.getByLabel('Password',{exact:true});await password.waitFor();
 if(await password.getAttribute('required')===null)throw Error('YAML-only import allowed a check without credentials');
 await cancel();
 const stored=await page.evaluate(()=>Object.values(sessionStorage).join(''));if(stored.includes('rtsp:')||stored.includes('MAC_CAMERA_'))throw Error('Import contents persisted');
 console.log(JSON.stringify({persisted_catalog_count:catalog.cameras.length,lost_import_posts:responses,exact_import_recovered:true,yaml_only_requires_credentials:true,cancel_cleanup:true}));
}finally{await browser.close()}
