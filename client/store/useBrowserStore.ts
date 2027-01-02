import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import AsyncStorage from '@react-native-async-storage/async-storage';
import React from 'react';
import { useConfigStore } from './useConfigStore';
import { record } from '../utils/metrics';
import { METRIC_NAMES } from '../utils/metricsCatalog';
import { nowMs } from '../utils/monotonicClock';

// --- Types ---

interface WebviewAction {
  conversation_id: string;
  action: string;
  target?: string;
  value?: string;
}

interface PendingApproval {
  action: WebviewAction;
  description: string;
}

export type CookieSyncStatus = 'idle' | 'synced' | 'error';

interface BrowserState {
  currentUrl: string;
  isVisible: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  isLoading: boolean;
  lastError: string | null;
  pageTitle: string;
  pendingApproval: PendingApproval | null;
  pendingAction: WebviewAction | null;
  lastExecutedId: string | null;
  aiStatus: string | null;

  // #155 cookie sync
  cookieSyncStatus: CookieSyncStatus;
  lastCookieSync: number | null;
  cookieSyncDomains: string[];

  // Actions
  navigate: (url: string) => void;
  setVisible: (visible: boolean) => void;
  setNavState: (canGoBack: boolean, canGoForward: boolean, url: string, title: string) => void;
  setLoading: (loading: boolean) => void;
  clearLastError: () => void;
  setLastExecutedId: (id: string | null) => void;
  setAiStatus: (status: string | null) => void;
  handleWebviewAction: (input: WebviewAction) => void;
  approveAction: () => void;
  denyAction: () => void;
  clearPendingAction: () => void;
  setCookieSyncStatus: (s: CookieSyncStatus) => void;
  setLastCookieSync: (n: number | null) => void;
  setCookieSyncDomains: (d: string[]) => void;
}

// --- Pure helpers ---

const SENSITIVE_INPUT_TYPES = ['password', 'email', 'tel'];
const SENSITIVE_ACTIONS = ['submit_form'];

const isSensitive = (action: string, target?: string): boolean => {
  if (SENSITIVE_ACTIONS.includes(action)) return true;
  if (!target) return false;
  const lower = target.toLowerCase();
  return SENSITIVE_INPUT_TYPES.some((t) => lower.includes(`type="${t}"`)) ||
    lower.includes('submit');
};

const formatActionDescription = (input: WebviewAction): string => {
  switch (input.action) {
    case 'navigate':
      return `Navigate to ${input.value}`;
    case 'click':
      return `Click element: ${input.target}`;
    case 'fill':
      return `Fill "${input.target}" with value`;
    case 'extract_dom':
      return 'Extract page structure';
    case 'submit_form':
      return `Submit form: ${input.target || 'current'}`;
    default:
      return `${input.action}: ${input.target || input.value || ''}`;
  }
};

// --- WebView ref (shared mutable ref, not in store) ---

export const webViewRef: React.RefObject<any> = React.createRef();

// --- Script injection ---

const injectScript = (script: string): void => {
  webViewRef.current?.injectJavaScript(script);
};

const buildDomExtractionScript = (): string => `
  (function(){
    try {
      var elements = document.querySelectorAll('button, input, textarea, select, [role="button"], h1, h2, h3');
      var results = [];
      var counter = 0;
      elements.forEach(function(el) {
        var rect = el.getBoundingClientRect();
        if (rect.width === 0 || rect.height === 0) return;
        var style = window.getComputedStyle(el);
        if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') return;

        var refId = 'e' + counter++;
        el.setAttribute('data-vela-id', refId);

        var text = (el.innerText || el.placeholder || el.value || '').trim();
        if (text.length > 100) {
          text = text.substring(0, 100) + '...';
        }

        results.push({
          id: '@' + refId,
          tag: el.tagName.toLowerCase(),
          type: el.type || '',
          text: text,
          title: el.title || '',
          placeholder: el.placeholder || ''
        });
      });
      window.ReactNativeWebView.postMessage(JSON.stringify({type: 'dom_extracted', data: results}));
    } catch(e) {
      window.ReactNativeWebView.postMessage(JSON.stringify({type: 'error', data: e.message}));
    }
  })();
`;

const buildTargetLookupScript = (target: string): string => {
  const escapedTarget = JSON.stringify(target);
  return `
      var target = ${escapedTarget};
      var el;
      if (target.startsWith("@e")) {
        var velaId = target.substring(1);
        el = document.querySelector('[data-vela-id=' + JSON.stringify(velaId) + ']');
      } else {
        el = document.querySelector(target);
      }
  `;
};

export const buildClickScript = (target: string): string => `
  (function(){
    try {
      ${buildTargetLookupScript(target)}
      if (el) {
        el.click();
        window.ReactNativeWebView.postMessage(JSON.stringify({type: 'click_success', data: 'Successfully clicked element: "' + target + '"'}));
      } else {
        window.ReactNativeWebView.postMessage(JSON.stringify({type: 'error', data: 'Element not found: "' + target + '"'}));
      }
    } catch(e) {
      window.ReactNativeWebView.postMessage(JSON.stringify({type: 'error', data: e.message}));
    }
  })();
`;

export const buildFillScript = (target: string, value: string): string => {
  const escaped = JSON.stringify(value);
  return `
    (function(){
      try {
        ${buildTargetLookupScript(target)}
        if (el) {
          el.focus();
          el.value = ${escaped};
          el.dispatchEvent(new Event('input', { bubbles: true }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
          window.ReactNativeWebView.postMessage(JSON.stringify({type: 'fill_success', data: 'Successfully filled element: "' + target + '"'}));
        } else {
          window.ReactNativeWebView.postMessage(JSON.stringify({type: 'error', data: 'Element not found: "' + target + '"'}));
        }
      } catch(e) {
        window.ReactNativeWebView.postMessage(JSON.stringify({type: 'error', data: e.message}));
      }
    })();
  `;
};

// --- Backend communication ---

export const normalizeNavigationUrl = (rawUrl: string): string => {
  const trimmed = (rawUrl || '').trim();
  if (!trimmed) return '';
  if (/^about:blank$/i.test(trimmed)) return 'about:blank';
  return /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
};

const normalizeUrl = (rawUrl: string): string => {
  const normalized = normalizeNavigationUrl(rawUrl);
  return normalized ? normalized.replace(/\/+$/, '') : '';
};

const sendResponse = async (conversationId: string, status: string, result: string): Promise<void> => {
  if (!conversationId) return;
  const { apiUrl, apiKey } = useConfigStore.getState();
  const formattedUrl = normalizeUrl(apiUrl);
  if (!formattedUrl || !apiKey) return;
  try {
      let response = await fetch(`${formattedUrl}/chat/webview/response`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${apiKey.trim()}`,
        },
        body: JSON.stringify({
          conversation_id: conversationId,
          status,
          result,
        }),
      });

      if (response.status === 404 || response.status === 405) {
        response = await fetch(`${formattedUrl}/webview/response`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${apiKey.trim()}`,
          },
          body: JSON.stringify({
            conversation_id: conversationId,
            status,
            result,
          }),
        });
      }

      if (!response.ok && response.status !== 404 && response.status !== 405) {
        console.warn('Webview response endpoint status:', response.status);
      }
  } catch (err) {
    console.warn('Network notice sending webview response to backend:', err);
  }
};

// --- Execute action (after approval or auto) ---

let browserLoadStartedAt: number | null = null;

const executeAction = (input: WebviewAction): void => {
  const store = useBrowserStore.getState();

  if (input.action === 'navigate' && input.value) {
    store.navigate(input.value);
    useBrowserStore.setState({
      pendingAction: { ...input },
      aiStatus: formatActionDescription(input),
    });
  } else {
    useBrowserStore.setState({
      pendingAction: { ...input },
      aiStatus: formatActionDescription(input),
    });
    setTimeout(() => {
      if (input.action === 'extract_dom') {
        injectScript(buildDomExtractionScript());
      } else if (input.action === 'click' && input.target) {
        injectScript(buildClickScript(input.target));
      } else if (input.action === 'fill' && input.target && input.value !== undefined) {
        injectScript(buildFillScript(input.target, input.value));
      }
    }, 300);
  }
};

// --- Store ---

export const useBrowserStore = create<BrowserState>()(
  persist(
    (set, get) => ({
      currentUrl: 'about:blank',
      isVisible: false,
      canGoBack: false,
      canGoForward: false,
      isLoading: false,
      lastError: null,
      pageTitle: '',
      pendingApproval: null,
      pendingAction: null,
      lastExecutedId: null,
      aiStatus: null,

      cookieSyncStatus: 'idle' as CookieSyncStatus,
      lastCookieSync: null as number | null,
      cookieSyncDomains: [] as string[],

      navigate: (url) => {
        const formatted = normalizeNavigationUrl(url);
        if (!formatted) return;
        browserLoadStartedAt = formatted !== 'about:blank' ? nowMs() : null;
        set({ currentUrl: formatted, isLoading: formatted !== 'about:blank', lastError: null });
      },

      setVisible: (visible) => set({ isVisible: visible }),

      setNavState: (canGoBack, canGoForward, url, title) =>
        set({ canGoBack, canGoForward, currentUrl: url, pageTitle: title }),

      setLoading: (loading) => set({ isLoading: loading }),

      clearLastError: () => set({ lastError: null }),

      setLastExecutedId: (id) => set({ lastExecutedId: id }),

      setAiStatus: (status) => set({ aiStatus: status }),

      handleWebviewAction: (input) => {
        set({ isVisible: true });

        if (isSensitive(input.action, input.target)) {
          set({
            pendingApproval: {
              action: input,
              description: formatActionDescription(input),
            },
          });
        } else {
          executeAction(input);
        }
      },

      approveAction: () => {
        const { pendingApproval } = get();
        if (!pendingApproval) return;
        set({ pendingApproval: null });
        executeAction(pendingApproval.action);
      },

      denyAction: () => {
        const { pendingApproval } = get();
        if (!pendingApproval) return;
        set({ pendingApproval: null, aiStatus: null });
        sendResponse(
          pendingApproval.action.conversation_id,
          'denied_by_user',
          'User denied the action'
        ).catch((err) => {
          console.warn('Webview deny response failed:', err);
        });
      },

      clearPendingAction: () => set({ pendingAction: null, aiStatus: null }),

      setCookieSyncStatus: (s) => set({ cookieSyncStatus: s }),
      setLastCookieSync: (n) => set({ lastCookieSync: n }),
      setCookieSyncDomains: (d) => set({ cookieSyncDomains: d }),
    }),
    {
      name: 'vela-browser-storage',
      storage: createJSONStorage(() => AsyncStorage),
      partialize: (state) => ({
        // persist only cookie sync + navigation + lastExecutedId; transient UI (isLoading, aiStatus etc) stays ephemeral
        currentUrl: state.currentUrl,
        lastExecutedId: state.lastExecutedId,
        cookieSyncStatus: state.cookieSyncStatus,
        lastCookieSync: state.lastCookieSync,
        cookieSyncDomains: state.cookieSyncDomains,
      }),
    }
  )
);

// --- WebView event handlers (called from _layout.tsx) ---

const extractLoadStartUrl = (
  urlOrEvent?: string | { nativeEvent?: { url?: string } }
): string => {
  if (typeof urlOrEvent === 'string') {
    return normalizeNavigationUrl(urlOrEvent);
  }
  const eventUrl = urlOrEvent?.nativeEvent?.url;
  if (typeof eventUrl === 'string') {
    return normalizeNavigationUrl(eventUrl);
  }
  return normalizeNavigationUrl(useBrowserStore.getState().currentUrl);
};

export const handleWebViewLoadStart = (
  urlOrEvent?: string | { nativeEvent?: { url?: string } }
): void => {
  const targetUrl = extractLoadStartUrl(urlOrEvent);
  if (targetUrl && targetUrl !== 'about:blank') {
    browserLoadStartedAt = nowMs();
    useBrowserStore.setState({ lastError: null });
  }
};

export const handleWebViewLoadError = (
  event?: { nativeEvent?: { description?: string; code?: number; url?: string } }
): void => {
  browserLoadStartedAt = null;
  const description = event?.nativeEvent?.description?.trim();
  const errorMessage = description || 'The page failed to load. Check the URL or try again.';
  const { pendingAction } = useBrowserStore.getState();
  if (pendingAction?.action === 'navigate') {
    sendResponse(
      pendingAction.conversation_id,
      'error',
      `Failed to load URL: ${pendingAction.value}`
    ).catch((err) => {
      console.warn('Webview load error response failed:', err);
    });
    useBrowserStore.setState({
      isLoading: false,
      lastError: errorMessage,
      pendingAction: null,
      aiStatus: null,
    });
    return;
  }
  useBrowserStore.setState({ isLoading: false, lastError: errorMessage });
};

export const handleWebViewLoadEnd = (): void => {
  if (browserLoadStartedAt !== null) {
    record(METRIC_NAMES.BROWSER_PAGE_LOAD_MS, Math.max(0, nowMs() - browserLoadStartedAt));
    browserLoadStartedAt = null;
  }
  const { pendingAction } = useBrowserStore.getState();
  useBrowserStore.setState({ isLoading: false });

  if (pendingAction?.action === 'navigate') {
    sendResponse(
      pendingAction.conversation_id,
      'success',
      `Successfully loaded URL: ${pendingAction.value}`
    ).catch((err) => {
      console.warn('Webview load end response failed:', err);
    });
    useBrowserStore.setState({ pendingAction: null, aiStatus: null });
  }
};

export const handleWebViewMessage = (event: { nativeEvent?: { data?: string } }): void => {
  const { pendingAction } = useBrowserStore.getState();
  try {
    const rawData = event?.nativeEvent?.data;
    if (typeof rawData !== 'string') {
      throw new Error('Missing webview event payload');
    }
    const response = JSON.parse(rawData) as { type?: string; data?: unknown };
    if (!pendingAction) return;

    const payload = typeof response.data === 'string' ? response.data : JSON.stringify(response.data);
    if (
      response.type === 'dom_extracted' ||
      response.type === 'click_success' ||
      response.type === 'fill_success'
    ) {
      sendResponse(pendingAction.conversation_id, 'success', payload).catch((err) => {
        console.warn('Webview message response failed:', err);
      });
      useBrowserStore.setState({ pendingAction: null, aiStatus: null });
    } else if (response.type === 'error') {
      sendResponse(pendingAction.conversation_id, 'error', payload).catch((err) => {
        console.warn('Webview message error response failed:', err);
      });
      useBrowserStore.setState({ pendingAction: null, aiStatus: null });
    }
  } catch (e) {
    console.error('Failed to parse webview message:', e);
    if (pendingAction) {
      sendResponse(pendingAction.conversation_id, 'error', 'Invalid response from webview').catch(
        (err) => {
          console.warn('Webview invalid response error failed:', err);
        }
      );
      useBrowserStore.setState({ pendingAction: null, aiStatus: null });
    }
  }
};
