import * as esbuild from 'esbuild'; import fs from 'fs';
const r = await esbuild.build({ entryPoints:['src/app.js'], bundle:true, minify:true, format:'iife', write:false, loader:{'.json':'json'} });
const js = r.outputFiles[0].text.replace(/<\/script/g,'<\\/script');
const html = fs.readFileSync('template.html','utf8').replace('/*BUNDLE*/', ()=>js);
fs.mkdirSync('../dist',{recursive:true}); fs.writeFileSync('../dist/index.html', html); console.log('dist/index.html', (html.length/1024|0)+'KB');
