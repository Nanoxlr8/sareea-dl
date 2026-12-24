/** Words of the extension, English and Arabic. The language is the browser's own. */
import type { NativeOutcome } from './native.ts';

const en = {
  name: 'Sareea DL',
  checking: 'Checking...',
  running: 'Sareea DL is running',
  notRunning: 'Sareea DL is not running',
  missing: 'Not connected to this browser',
  missingHint: 'Open Sareea DL, go to Settings, Browser, and press Install.',
  unreachable: 'Could not reach Sareea DL',
  kept: 'The last file stayed in the browser',
  menu: 'Download with Sareea DL',
  open: 'Open',
  capture: 'Send downloads to Sareea DL',
  captureHint: 'Off: the browser keeps them',
  pauseTitle: 'Take a short break',
  pauseHint: 'Leave it to the browser',
  pause: 'Pause 5 min',
  paused: 'Paused',
  resume: 'Resume',
  leftOne: 'One more minute in the browser',
  leftTwo: '2 more minutes in the browser',
  leftMany: '{n} more minutes in the browser',
  cookies: 'Sites that need sign-in',
  cookiesHint: 'Some downloads only work while you are signed in. Allow one site at a time: the sign-in goes with that one download to the app on this PC and is never saved.',
  site: 'Site address',
  allow: 'Allow',
  revoke: 'Remove',
  allowed: 'Allowed sites',
  noneAllowed: 'None. No site can be read.',
  badSite: 'Enter a site address such as https://example.com',
  notGranted: 'The browser did not allow it.',
  rules: 'What to send',
  types: 'File types',
  minSize: 'Any file from this size',
  minSizeHint: 'In MB. 0 turns this off.',
  askMenu: 'Ask about sign-in when I use the right-click menu',
  reset: 'Reset',
};

export type PopupKey = keyof typeof en;

const ar: Record<PopupKey, string> = {
  name: 'سريع DL',
  checking: 'جارٍ التحقق...',
  running: 'سريع DL يعمل',
  notRunning: 'سريع DL لا يعمل',
  missing: 'غير مرتبط بهذا المتصفح',
  missingHint: 'افتح سريع DL، ثم الإعدادات، ثم المتصفح، واضغط «تثبيت».',
  unreachable: 'تعذّر الاتصال ببرنامج سريع DL',
  kept: 'بقي الملف الأخير في المتصفح',
  menu: 'التنزيل بواسطة سريع DL',
  open: 'فتح',
  capture: 'إرسال التنزيلات إلى سريع DL',
  captureHint: 'عند الإيقاف ينزّل المتصفح كالمعتاد',
  pauseTitle: 'استراحة قصيرة',
  pauseHint: 'تبقى تنزيلات الدقائق الخمس القادمة في المتصفح',
  pause: 'إيقاف 5 دقائق',
  paused: 'متوقف مؤقتًا',
  resume: 'استئناف',
  leftOne: 'دقيقة واحدة أخرى في المتصفح',
  leftTwo: 'دقيقتان أخريان في المتصفح',
  leftMany: '{n} دقائق أخرى في المتصفح',
  cookies: 'مواقع تحتاج إلى تسجيل الدخول',
  cookiesHint: 'بعض التنزيلات لا تعمل إلا وأنت مسجّل الدخول. اسمح لكل موقع على حدة: يُرسل تسجيل الدخول مع ذلك التنزيل وحده إلى البرنامج على جهازك ولا يُحفظ أبدًا.',
  site: 'عنوان الموقع',
  allow: 'السماح',
  revoke: 'إزالة',
  allowed: 'المواقع المسموح بها',
  noneAllowed: 'لا يوجد. لا يمكن قراءة أي موقع.',
  badSite: 'أدخل عنوان موقع مثل https://example.com',
  notGranted: 'لم يسمح المتصفح بذلك.',
  rules: 'ما الذي يُرسل',
  types: 'أنواع الملفات',
  minSize: 'أي ملف بدءًا من هذا الحجم',
  minSizeHint: 'بالميغابايت. القيمة 0 توقف هذا الخيار.',
  askMenu: 'السؤال عن تسجيل الدخول عند استخدام قائمة الزر الأيمن',
  reset: 'استعادة الأصل',
};

export const POPUP_STRINGS = { en, ar };

export type PopupLanguage = keyof typeof POPUP_STRINGS;

/** "ar", "ar-SA" and so on are Arabic; everything else is English. */
export const popupLanguage = (browser: string): PopupLanguage => (/^ar\b/i.test(browser) ? 'ar' : 'en');

/** What the answer of the app means, in one line. */
export const STATUS: Record<NativeOutcome['kind'], PopupKey> = { ok: 'running', 'app-not-running': 'notRunning', 'host-missing': 'missing', rejected: 'kept', failed: 'unreachable' };

/** How long the pause still lasts (1 to 5 minutes), in words. */
export function pauseLeft(t: (k: PopupKey) => string, minutes: number): string {
  return t(minutes === 1 ? 'leftOne' : minutes === 2 ? 'leftTwo' : 'leftMany').replace('{n}', String(minutes));
}
