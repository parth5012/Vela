/**
 * Module intent: the single source for the HTML/JS snippets that implement the
 * WebView <-> React Native message bridge (script-load failures and height
 * reporting). Both the LaTeX and Mermaid renderers embed these strings in their
 * generated documents; keeping them here prevents the protocol from drifting.
 */

export const SCRIPT_ERROR_HANDLER = `
      <script>
        function handleScriptError() {
          if (window.ReactNativeWebView) {
            window.ReactNativeWebView.postMessage(JSON.stringify({ error: true }));
          }
        }
      </script>`;

export const SEND_HEIGHT_FUNCTION = `
          function sendHeight() {
            const height = document.documentElement.scrollHeight || document.body.scrollHeight;
            if (window.ReactNativeWebView) {
              window.ReactNativeWebView.postMessage(JSON.stringify({ height: height }));
            }
          }`;
