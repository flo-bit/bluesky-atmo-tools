export const LANGUAGES = [
	'en',
	'de',
	'es',
	'fr',
	'it',
	'pt',
	'nl',
	'pl',
	'sv',
	'da',
	'fi',
	'nb',
	'cs',
	'tr',
	'uk',
	'ru',
	'el',
	'he',
	'ar',
	'fa',
	'hi',
	'id',
	'th',
	'vi',
	'ko',
	'ja',
	'zh'
];
const names = new Intl.DisplayNames(['en'], { type: 'language' });
export const languageName = (code: string) => names.of(code) ?? code;
export const browserLanguage = () =>
	typeof navigator === 'undefined' ? 'en' : navigator.language.split('-')[0];
