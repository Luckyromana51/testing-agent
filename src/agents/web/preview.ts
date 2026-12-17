/**
 * Round 11 (Lucky B3): parts of a page that show a document or a drawing, not the page's own
 * controls: PDF.js text and annotation layers, file previews and thumbnails, canvases, and rich
 * text or code editors. Their spans and handles are not buttons, so tap-target and similar
 * layout checks skip anything inside them.
 */
export const PREVIEW_SELECTOR = [
  "canvas",
  "svg[class*=preview i]",
  ".textLayer",
  ".annotationLayer",
  ".pdfViewer",
  ".page[data-page-number]",
  "[class*=pdf-viewer i]",
  "[class*=pdfviewer i]",
  "[class*=preview i]",
  "[class*=thumbnail i]",
  "[class*=thumb-list i]",
  "[class*=viewer i]",
  "[class*=sortable i] [draggable=true]",
  "[contenteditable=true]",
  "[contenteditable='']",
  ".ql-editor",
  ".ProseMirror",
  ".tox",
  ".cke",
  ".CodeMirror",
  ".cm-editor",
  ".monaco-editor",
  ".konvajs-content",
  ".fabric-canvas",
  ".canvas-container",
].join(", ");
