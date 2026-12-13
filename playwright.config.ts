import { defineConfig } from '@playwright/test';
const port = Number(process.env.TEST_PORT ?? 5189);
const baseURL = `http://127.0.0.1:${port}`;
export default defineConfig({
	testDir: 'tests',
	expect: { timeout: 15000 },
	timeout: 60000,
	testMatch: '**/*.spec.ts',
	outputDir: 'test-results',
	use: { baseURL },
	webServer: {
		command: `pnpm dev --port ${port}`,
		url: baseURL,
		reuseExistingServer: !process.env.TEST_PORT,
		timeout: 120000
	},
	projects: [
		{ name: 'desktop', use: { viewport: { width: 1366, height: 900 } } },
		{
			name: 'phone',
			use: {
				viewport: { width: 390, height: 844 },
				isMobile: true,
				hasTouch: true,
				colorScheme: 'dark'
			}
		}
	]
});
