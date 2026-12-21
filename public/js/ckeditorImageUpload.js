// public/js/ckeditorImageUpload.js — image uploads for the admin's
// CKEditor 4 editors (lesson notes, lesson plans, modules, course details,
// projects). Load it right after ckeditor.js.
//
// Why: copy-pasting from Google Docs / Google Slides / PowerPoint only puts
// a STILL picture of an animated GIF on the clipboard (Google doesn't copy
// the animation), so the GIF never plays on the platform. With this, the
// original .gif file can go straight into the editor and is stored
// untouched (POST /admin/editor/upload-image), so it plays for students:
//   * drag the .gif file from your computer into the editor, or
//   * click the still image → Image button → "Upload" tab → choose the
//     .gif → "Send it to the Server" → OK (replaces it in place).
(function () {
  if (!window.CKEDITOR) return;
  var meta = document.querySelector('meta[name="csrf-token"]');
  var token = meta && meta.getAttribute("content");
  // Native XHR uploads can't carry the X-CSRF-Token header public/js/csrf.js
  // adds to fetch(); the CSRF middleware also accepts ?_csrf= for exactly
  // this (multipart bodies aren't parsed before the check runs).
  var url = "/admin/editor/upload-image" + (token ? "?_csrf=" + encodeURIComponent(token) : "");

  CKEDITOR.config.uploadUrl = url; // drag-drop / paste of image files
  CKEDITOR.config.imageUploadUrl = url;
  CKEDITOR.config.filebrowserImageUploadUrl = url; // Image dialog → Upload tab
  CKEDITOR.config.filebrowserUploadMethod = "xhr";

  // After pasting from Google Docs/Slides, explain why a GIF won't move and
  // how to fix it — once per editor, only when the paste had images.
  CKEDITOR.on("instanceReady", function (ev) {
    var editor = ev.editor;
    var told = false;
    editor.on("paste", function (e) {
      var html = (e.data && e.data.dataValue) || "";
      if (told || !/<img[^>]+googleusercontent\.com/i.test(html)) return;
      told = true;
      var msg = "Pasted from Google: images arrive as still pictures, so a GIF won't move. " +
        "To make it play: click the image → Image button → Upload → choose the .gif file → " +
        "Send it to the Server → OK. (Or drag the .gif file straight into the editor.)";
      setTimeout(function () {
        if (editor.showNotification) editor.showNotification(msg, "info", 15000);
        else alert(msg);
      }, 300);
    });
  });
})();
