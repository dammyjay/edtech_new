// public/js/ckeditorConfig.js — shared CKEditor 4 settings. Load it right
// after ckeditor.js on every page that uses the editor.
//
// versionCheck: CKEditor 4.22+ shows a red "This CKEditor version is not
// secure" banner inside the editor (the free 4.x line has ended and the
// fixes are in the paid LTS releases). It is a notice, not an error, and
// it alarmed staff, so it is turned off for every editor on the platform.
(function () {
  if (window.CKEDITOR) window.CKEDITOR.config.versionCheck = false;
})();
