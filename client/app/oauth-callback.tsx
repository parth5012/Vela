import React, { useEffect, useState, useCallback } from 'react';
import { Platform, Linking } from 'react-native';
import { useRouter, useLocalSearchParams } from 'expo-router';
import { useGoogleAuthStore } from '../store/useGoogleAuthStore';
import { useConfigStore } from '../store/useConfigStore';
import { useAurora } from '../hooks/useAurora';
import OAuthCallbackScreen from '../components/oauth/OAuthCallbackScreen';

const ALLOWED_AUTH_SCHEMES = new Set(['https:', 'http:', 'vela-client:']);

export function isAllowedAuthUrl(rawUrl: string): boolean {
  const trimmed = rawUrl.trim();
  if (!trimmed || /[\u0000-\u001f\u007f]/.test(trimmed)) return false;
  const schemeMatch = /^([a-z][a-z0-9+.-]*):/i.exec(trimmed);
  if (!schemeMatch) return false;
  const scheme = `${schemeMatch[1].toLowerCase()}:`;
  if (!ALLOWED_AUTH_SCHEMES.has(scheme)) return false;
  if (scheme === 'vela-client:') {
    return /^vela-client:\/\/[^\s]+$/i.test(trimmed);
  }
  try {
    const parsed = new URL(trimmed);
    return (parsed.protocol === 'https:' || parsed.protocol === 'http:') && parsed.hostname.length > 0;
  } catch {
    return false;
  }
}

export function resolveAuthUrl(baseApiUrl: string, authorizeUrl: unknown): string | null {
  if (typeof authorizeUrl !== 'string') return null;
  const trimmedAuth = authorizeUrl.trim();
  if (!trimmedAuth) return null;
  const hasExplicitScheme = /^[a-z][a-z0-9+.-]*:/i.test(trimmedAuth);
  const candidate = hasExplicitScheme
    ? trimmedAuth
    : `${baseApiUrl}${trimmedAuth.startsWith('/') ? '' : '/'}${trimmedAuth}`;
  return isAllowedAuthUrl(candidate) ? candidate : null;
}

export default function OAuthCallbackRoute() {
  const router = useRouter();
  const { status, message } = useLocalSearchParams<{ status?: string; message?: string }>();
  
  const [verdict, setVerdict] = useState<'success' | 'error' | null>(() => {
    if (status === 'error') return 'error';
    return null;
  });
  
  const [errorMessage, setErrorMessage] = useState<string | undefined>(message);
  
  const { colors } = useAurora();
  const accent = colors.aurora1;
  const accentSoft = colors.aurora2;
  
  const user = useGoogleAuthStore((s: any) => s.user);
  const apiUrlRaw = useConfigStore((s: any) => s.apiUrl);
  const apiKey = useConfigStore((s: any) => s.apiKey);

  const checkTokenStatus = useCallback(async () => {
    if (!apiUrlRaw || !apiKey) {
      setVerdict('error');
      setErrorMessage('Server URL or API Key is not configured.');
      return false;
    }
    try {
      const formatted = apiUrlRaw.trim().replace(/\/+$/, '');
      const url = `${formatted}/oauth/token/status`;
      const res = await fetch(url, {
        headers: {
          Authorization: `Bearer ${apiKey.trim()}`,
        },
      });
      if (res.ok) {
        const data = await res.json();
        if (data.connected === true) {
          useGoogleAuthStore.getState().setBackendConnected(true);
          if (data.user) {
            useGoogleAuthStore.getState().setUser({
              name: data.user.name || 'Google User',
              email: data.user.email || '',
              picture: data.user.picture || undefined,
            });
          }
          setVerdict('success');
          return true;
        }
      }
    } catch (err) {
      console.error('[oauth-callback] error checking status:', err);
    }
    return false;
  }, [apiUrlRaw, apiKey]);

  useEffect(() => {
    if (status === 'error') {
      return;
    }

    let isMounted = true;
    let pollCount = 0;
    let timerId: ReturnType<typeof setTimeout> | null = null;
    const maxPolls = 20;

    const poll = async () => {
      if (!isMounted) return;
      const verified = await checkTokenStatus();
      if (!isMounted || verified) return;

      pollCount++;
      if (pollCount >= maxPolls) {
        setVerdict('error');
        setErrorMessage('Verification timed out. Google Workspace connection could not be verified.');
        return;
      }
      timerId = setTimeout(poll, 1500);
    };

    void poll();

    return () => {
      isMounted = false;
      if (timerId !== null) {
        clearTimeout(timerId);
        timerId = null;
      }
    };
  }, [status, checkTokenStatus]);

  const handleReturnToChat = () => {
    router.navigate('/');
  };

  const handleClose = () => {
    if (Platform.OS === 'web' && typeof window !== 'undefined') {
      window.close();
    }
  };

  const handleTryAgain = async () => {
    if (!apiUrlRaw) return;
    const redirectUri = Platform.OS === 'web'
      ? (typeof window !== 'undefined' ? `${window.location.origin}/oauth-callback` : '')
      : 'vela-client://oauth/callback';
    const formatted = apiUrlRaw.trim().replace(/\/+$/, '');
    try {
      const res = await fetch(`${formatted}/oauth/google/authorize/start`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
        },
        body: JSON.stringify({ redirect_uri: redirectUri }),
      });
      if (!res.ok) return;
      const data = await res.json();
      const authUrl = resolveAuthUrl(formatted, data?.authorize_url);
      if (!authUrl || (!authUrl.startsWith('https://') && !authUrl.startsWith('http://'))) {
        setVerdict('error');
        setErrorMessage('Received an invalid authorization URL.');
        return;
      }
      if (Platform.OS === 'web' && typeof window !== 'undefined') {
        window.location.href = authUrl;
      } else {
        await Linking.openURL(authUrl);
      }
    } catch {
      // ignore
    }
  };

  const handleTroubleshoot = () => {
    Linking.openURL('https://support.google.com/accounts');
  };

  return (
    <OAuthCallbackScreen
      status={verdict}
      account={user}
      message={errorMessage}
      colors={colors}
      accent={accent}
      accentSoft={accentSoft}
      onReturnToChat={handleReturnToChat}
      onClose={handleClose}
      onTryAgain={handleTryAgain}
      onTroubleshoot={handleTroubleshoot}
    />
  );
}
