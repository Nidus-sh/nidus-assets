/**
 * Prints a standalone HTML document from a hidden iframe so only the document
 * prints (without app navigation, dialogs, or page chrome).
 */
export function printHtmlDocument(html: string) {
  const frame = document.createElement("iframe");
  frame.setAttribute("aria-hidden", "true");
  frame.tabIndex = -1;
  frame.style.cssText = "position:fixed;right:0;bottom:0;width:0;height:0;border:0;opacity:0;";
  let removed = false;
  const remove = () => {
    if (!removed) {
      removed = true;
      frame.remove();
    }
  };
  frame.onload = () => {
    const win = frame.contentWindow;
    if (!win) {
      remove();
      return;
    }
    win.addEventListener("afterprint", () => window.setTimeout(remove, 500));
    win.focus();
    win.print();
    window.setTimeout(remove, 60_000);
  };
  frame.srcdoc = html;
  document.body.appendChild(frame);
}
