import { copyFile, readFile, writeFile } from 'node:fs/promises';
import { Search } from '@sketchyicons/svelte/icons/search';
import { Resvg } from '@resvg/resvg-js';
import { chromium } from '@playwright/test';

const blue = '#4f39f6';
const icon = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28">
 <rect width="28" height="28" rx="7.25" fill="${blue}"/>
 <g transform="translate(2 2)" fill="none" stroke="white" stroke-width="2.35" stroke-linecap="round" stroke-linejoin="round">
${Search.map(([tag, { d }]) => `  <${tag} d="${d}"/>`).join('\n')}
 </g>
</svg>\n`);
await writeFile('static/icon.svg', icon);
await copyFile('node_modules/@sketchyicons/svelte/NOTICE', 'static/sketchyicons-notice.txt');
for (const [file, value] of [
	['icon', 512],
	['favicon', 16]
])
	await writeFile(
		`static/${file}.png`,
		new Resvg(icon, { fitTo: { mode: 'width', value } }).render().asPng()
	);
const font = await readFile(
	'node_modules/@fontsource-variable/figtree/files/figtree-latin-wght-normal.woff2'
);
const browser = await chromium.launch();
try {
	const page = await browser.newPage({ viewport: { width: 1200, height: 630 } });
	await page.setContent(
		`<style>@font-face{font-family:Figtree;src:url(data:font/woff2;base64,${font.toString('base64')})}body{margin:0;display:grid;place-content:center;justify-items:center;height:100vh;background:#f3f2ff;color:#18181b;font:750 46px Figtree;letter-spacing:-2px}h1{font-size:106px;letter-spacing:-6px;margin:42px 0 16px}span{color:${blue}}</style><img width="134" src="data:image/svg+xml;base64,${icon.toString('base64')}"><h1>Find that post <span>again.</span></h1>bluesky.atmo.tools`
	);
	await page.evaluate(() => document.fonts.ready);
	await page.screenshot({ path: 'static/share.png' });
} finally {
	await browser.close();
}
