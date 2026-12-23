/** Every text of the extension, in English and Arabic, in the words the app itself uses. Pure. */
import type { NativeOutcome } from './native.ts';

const en = {
  checking: 'Checking...',
  running: 'Sareea DL is running',
  notRunning: 'Sareea DL is not running',
  notInstalled: 'The browser connection is not set up. In Sareea DL, open Settings and press Install.',
  leftToBrowser: 'The last file stayed in the browser',
  noAnswer: 'Sareea DL does not answer',
  open: 'Open',
  capture: 'Send downloads to Sareea DL',
  pause: 'Pause 5 min',
  resume: 'Resume now',
  paused: 'Paused for {n} min. Downloads stay in the browser.',
  sites: 'Sites with sign-in',
  sitesNote: 'Files behind a sign-in need the cookies of that site. Allow one site at a time: the cookies go to the app on this PC with that one download, and are never saved.',
  siteInput: 'Site address',
  allow: 'Allow',
  revoke: 'Remove',
  allowed: 'Allowed sites',
  noneAllowed: 'None. No site can be read.',
  badSite: 'Enter a site address such as https://example.com',
  notGranted: 'The browser did not grant it.',
  rules: 'What is sent',
  types: 'File types',
  minSize: 'And any file of at least (MB, 0 = off)',
  askMenu: 'Ask for sign-in cookies in the right-click menu',
  reset: 'Reset',
  menu: 'Download with Sareea DL',
};

export type TextKey = keyof typeof en;

const ar: Record<TextKey, string> = {
  checking: 'جارٍ التحقق...',
  running: 'سريع DL يعمل',
  notRunning: 'سريع DL لا يعمل',
  notInstalled: 'الاتصال بالمتصفح غير مُعدّ. افتح الإعدادات في سريع DL واضغط «تثبيت».',
  leftToBrowser: 'بقي الملف الأخير في المتصفح',
  noAnswer: 'سريع DL لا يستجيب',
  open: 'فتح',
  capture: 'إرسال التنزيلات إلى سريع DL',
  pause: 'إيقاف 5 دقائق',
  resume: 'استئناف الآن',
  paused: 'متوقف لمدة {n} د. تبقى التنزيلات في المتصفح.',
  sites: 'مواقع تتطلب تسجيل الدخول',
  sitesNote: 'الملفات التي تتطلب تسجيل الدخول تحتاج إلى ملفات ارتباط ذلك الموقع. اسمح بموقع واحد في كل مرة: تُرسل إلى البرنامج على هذا الجهاز مع ذلك التنزيل وحده ولا تُحفظ أبدًا.',
  siteInput: 'عنوان الموقع',
  allow: 'سماح',
  revoke: 'إزالة',
  allowed: 'المواقع المسموح بها',
  noneAllowed: 'لا يوجد. لا يمكن قراءة أي موقع.',
  badSite: 'أدخل عنوان موقع مثل https://example.com',
  notGranted: 'لم يسمح المتصفح بذلك.',
  rules: 'ما الذي يُرسل',
  types: 'أنواع الملفات',
  minSize: 'وأي ملف لا يقل عن (م.ب، 0 = معطّل)',
  askMenu: 'طلب ملفات ارتباط تسجيل الدخول من قائمة الزر الأيمن',
  reset: 'إعادة الضبط',
  menu: 'التنزيل بواسطة سريع DL',
};

export const TEXTS: Record<'en' | 'ar', Record<TextKey, string>> = { en, ar };

/** From the language of the browser ("ar-EG"). */
export function languageOf(browserLanguage: string): 'en' | 'ar' {
  return /^ar\b/i.test(browserLanguage) ? 'ar' : 'en';
}

export function outcomeKey(o: NativeOutcome): TextKey {
  switch (o.kind) {
    case 'ok':
      return 'running';
    case 'app-not-running':
      return 'notRunning';
    case 'host-missing':
      return 'notInstalled';
    case 'rejected':
      return 'leftToBrowser';
    default:
      return 'noAnswer';
  }
}
