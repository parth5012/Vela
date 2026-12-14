import { ensureStandaloneRunner } from './helpers/standaloneRunner';
import { classifyAction, evaluateSafety, getCategoryLabel } from '../utils/safetyManager';
import { useConfigStore } from '../store/useConfigStore';

ensureStandaloneRunner();

describe('Safety Manager Helper', () => {
  beforeEach(() => {
    useConfigStore.getState().clearConfig();
  });

  describe('classifyAction', () => {
    it('should classify high risk actions correctly via device_open_app or typed password value', () => {
      expect(classifyAction('device_open_app', 'click on root button')).toBe('root_shizuku');
      expect(classifyAction('device_open_app', 'toggle Accessibility Service')).toBe('permission_toggles');
      expect(classifyAction('device_open_app', 'install sideload warning')).toBe('sideloads');
      expect(classifyAction('device_type', 'password_field', 'secret_password_123')).toBe('passwords_otps');
    });

    it('should classify medium risk app launches correctly', () => {
      expect(classifyAction('device_open_app', 'Google Play Store')).toBe('play_installs');
      expect(classifyAction('device_open_app', 'Settings')).toBe('settings_changes');
    });

    it('should fallback base action categories directly without fragile target matching', () => {
      expect(classifyAction('device_tap', 'delete folder')).toBe('tap');
      expect(classifyAction('device_type', 'some input')).toBe('type');
      expect(classifyAction('device_swipe')).toBe('swipe');
      expect(classifyAction('device_screen_read')).toBe('screen_read');
      expect(classifyAction('device_info')).toBe('info');
      expect(classifyAction('device_screenshot')).toBe('screenshot');
      expect(classifyAction('device_scroll')).toBe('scroll');
      expect(classifyAction('device_press_key')).toBe('press_key');
      expect(classifyAction('device_set_volume')).toBe('set_volume');
      expect(classifyAction('device_set_brightness')).toBe('settings_changes');
      expect(classifyAction('device_set_alarm')).toBe('settings_changes');
      expect(classifyAction('device_call')).toBe('calls');
      expect(classifyAction('device_sms')).toBe('send_communication');
      expect(classifyAction('device_contact')).toBe('contacts');
    });
  });

  describe('evaluateSafety', () => {
    it('should allow auto actions immediately', async () => {
      const res = await evaluateSafety('device_screenshot', undefined, undefined, undefined, 'thread_123');
      expect(res.status).toBe('success');
      expect(res.result).toBe('Allowed automatically');
    });

    it('should deny actions immediately when configured deny', async () => {
      // default: passwords_otps is 'deny'
      const res = await evaluateSafety('device_type', 'Enter password', 'secret_password_123');
      expect(res.status).toBe('error');
      expect(res.result).toContain('Blocked by Owner policy');
    });

    it('should upgrade auto action to confirm when sensitive word matched in value', async () => {
      const mockRequest = jest.fn().mockImplementation(() =>
        Promise.resolve({ status: 'success', result: 'Approved' })
      );
      const { useSafetyStore } = require('../store/useSafetyStore');
      const originalRequest = useSafetyStore.getState().requestApproval;
      useSafetyStore.setState({ requestApproval: mockRequest });

      try {
        const res = await evaluateSafety('device_scroll', undefined, 'delete my account');
        expect(mockRequest).toHaveBeenCalled();
        expect(res.status).toBe('success');
      } finally {
        useSafetyStore.setState({ requestApproval: originalRequest });
      }
    });

    it('should upgrade auto action to confirm when sensitive word matched in target', async () => {
      const mockRequest = jest.fn().mockImplementation(() =>
        Promise.resolve({ status: 'success', result: 'Approved' })
      );
      const { useSafetyStore } = require('../store/useSafetyStore');
      const originalRequest = useSafetyStore.getState().requestApproval;
      useSafetyStore.setState({ requestApproval: mockRequest });

      try {
        const res = await evaluateSafety('device_scroll', 'delete my account', undefined);
        expect(mockRequest).toHaveBeenCalled();
        expect(res.status).toBe('success');
      } finally {
        useSafetyStore.setState({ requestApproval: originalRequest });
      }
    });

    it('should require confirmation for default-confirm categories (tap/type/swipe) even without sensitive words', async () => {
      // Regression guard for the audit fix: tap/type/swipe now default to
      // 'confirm' in useConfigStore, so they must route through the approval
      // modal instead of executing automatically.
      const mockRequest = jest.fn().mockImplementation(() =>
        Promise.resolve({ status: 'success', result: 'Approved' })
      );
      const { useSafetyStore } = require('../store/useSafetyStore');
      const originalRequest = useSafetyStore.getState().requestApproval;
      useSafetyStore.setState({ requestApproval: mockRequest });

      try {
        for (const toolName of ['device_tap', 'device_type', 'device_swipe']) {
          mockRequest.mockClear();
          const res = await evaluateSafety(toolName, 'harmless target', 'plain value');
          expect(mockRequest).toHaveBeenCalledTimes(1);
          expect(mockRequest.mock.calls[0][0].toolName).toBe(toolName);
          expect(res).toEqual({ status: 'success', result: 'Approved' });
        }
      } finally {
        useSafetyStore.setState({ requestApproval: originalRequest });
      }
    });

    it('should return an error result when the approval modal rejects', async () => {
      const mockRequest = jest.fn().mockImplementation(() =>
        Promise.reject(new Error('modal dismissed'))
      );
      const { useSafetyStore } = require('../store/useSafetyStore');
      const originalRequest = useSafetyStore.getState().requestApproval;
      useSafetyStore.setState({ requestApproval: mockRequest });

      try {
        const res = await evaluateSafety('device_tap', 'ok button');
        expect(res.status).toBe('error');
        expect(res.result).toContain('Safety evaluation failed');
        expect(res.result).toContain('modal dismissed');
      } finally {
        useSafetyStore.setState({ requestApproval: originalRequest });
      }
    });

    it('should block a category flipped to deny at runtime before asking', async () => {
      const previous = useConfigStore.getState().deviceAgentPermissions.tap;
      useConfigStore.getState().setDeviceAgentPermission('tap', 'deny');
      try {
        const res = await evaluateSafety('device_tap', 'ok button');
        expect(res.status).toBe('error');
        expect(res.result).toContain('Tap Screen');
      } finally {
        useConfigStore.getState().setDeviceAgentPermission('tap', previous);
      }
    });

    describe('call, sms, and contacts safety tiers (#377)', () => {
      it('should return accurate category labels for calls, send_communication, and contacts', () => {
        expect(getCategoryLabel('calls')).toBe('Make Phone Calls');
        expect(getCategoryLabel('send_communication')).toBe('Send Communications');
        expect(getCategoryLabel('contacts')).toBe('Search Contacts');
      });

      it('should require confirmation for device_call with shipped defaults (confirm-before-call)', async () => {
        const mockRequest = jest.fn().mockResolvedValue({ status: 'success', result: 'Approved' });
        const { useSafetyStore } = require('../store/useSafetyStore');
        const originalRequest = useSafetyStore.getState().requestApproval;
        useSafetyStore.setState({ requestApproval: mockRequest });

        try {
          const res = await evaluateSafety('device_call', '+1234567890');
          expect(mockRequest).toHaveBeenCalledTimes(1);
          expect(mockRequest.mock.calls[0][0].toolName).toBe('device_call');
          expect(mockRequest.mock.calls[0][0].target).toBe('+1234567890');
          expect(res).toEqual({ status: 'success', result: 'Approved' });
        } finally {
          useSafetyStore.setState({ requestApproval: originalRequest });
        }
      });

      it('should require confirmation for device_sms with shipped defaults (confirm-before-send)', async () => {
        const mockRequest = jest.fn().mockResolvedValue({ status: 'success', result: 'Approved' });
        const { useSafetyStore } = require('../store/useSafetyStore');
        const originalRequest = useSafetyStore.getState().requestApproval;
        useSafetyStore.setState({ requestApproval: mockRequest });

        try {
          const res = await evaluateSafety('device_sms', '+1234567890', 'Hello there');
          expect(mockRequest).toHaveBeenCalledTimes(1);
          expect(mockRequest.mock.calls[0][0].toolName).toBe('device_sms');
          expect(mockRequest.mock.calls[0][0].target).toBe('+1234567890');
          expect(mockRequest.mock.calls[0][0].value).toBe('Hello there');
          expect(res).toEqual({ status: 'success', result: 'Approved' });
        } finally {
          useSafetyStore.setState({ requestApproval: originalRequest });
        }
      });

      it('should allow device_contact automatically with shipped defaults (read-only auto tier)', async () => {
        const res = await evaluateSafety('device_contact', 'Alice');
        expect(res.status).toBe('success');
        expect(res.result).toBe('Allowed automatically');
      });

      it('should block device_call when calls tier is set to deny', async () => {
        const previous = useConfigStore.getState().deviceAgentPermissions.calls;
        useConfigStore.getState().setDeviceAgentPermission('calls', 'deny');
        try {
          const res = await evaluateSafety('device_call', '+1234567890');
          expect(res.status).toBe('error');
          expect(res.result).toContain('Make Phone Calls');
          expect(res.result).toContain('Blocked (Deny)');
        } finally {
          useConfigStore.getState().setDeviceAgentPermission('calls', previous);
        }
      });

      it('should block device_sms when send_communication tier is set to deny', async () => {
        const previous = useConfigStore.getState().deviceAgentPermissions.send_communication;
        useConfigStore.getState().setDeviceAgentPermission('send_communication', 'deny');
        try {
          const res = await evaluateSafety('device_sms', '+1234567890', 'Hello');
          expect(res.status).toBe('error');
          expect(res.result).toContain('Send Communications');
          expect(res.result).toContain('Blocked (Deny)');
        } finally {
          useConfigStore.getState().setDeviceAgentPermission('send_communication', previous);
        }
      });

      it('should block device_contact when contacts tier is set to deny', async () => {
        const previous = useConfigStore.getState().deviceAgentPermissions.contacts;
        useConfigStore.getState().setDeviceAgentPermission('contacts', 'deny');
        try {
          const res = await evaluateSafety('device_contact', 'Alice');
          expect(res.status).toBe('error');
          expect(res.result).toContain('Search Contacts');
          expect(res.result).toContain('Blocked (Deny)');
        } finally {
          useConfigStore.getState().setDeviceAgentPermission('contacts', previous);
        }
      });

      it('should safely fall back to auto if persisted permissions predate the contacts key', async () => {
        const currentPerms = { ...useConfigStore.getState().deviceAgentPermissions };
        delete (currentPerms as any).contacts;
        useConfigStore.setState({ deviceAgentPermissions: currentPerms });

        const res = await evaluateSafety('device_contact', 'Bob');
        expect(res.status).toBe('success');
        expect(res.result).toBe('Allowed automatically');
      });

      it('should require confirmation for device_set_alarm (settings_changes tier)', async () => {
        const mockRequest = jest.fn().mockResolvedValue({ status: 'success', result: 'Approved' });
        const { useSafetyStore } = require('../store/useSafetyStore');
        const originalRequest = useSafetyStore.getState().requestApproval;
        useSafetyStore.setState({ requestApproval: mockRequest });

        try {
          const res = await evaluateSafety('device_set_alarm', '07:30', 'Wake up');
          expect(mockRequest).toHaveBeenCalledTimes(1);
          expect(mockRequest.mock.calls[0][0].toolName).toBe('device_set_alarm');
          expect(res).toEqual({ status: 'success', result: 'Approved' });
        } finally {
          useSafetyStore.setState({ requestApproval: originalRequest });
        }
      });

      it('should require confirmation for device_set_brightness (settings_changes tier)', async () => {
        const mockRequest = jest.fn().mockResolvedValue({ status: 'success', result: 'Approved' });
        const { useSafetyStore } = require('../store/useSafetyStore');
        const originalRequest = useSafetyStore.getState().requestApproval;
        useSafetyStore.setState({ requestApproval: mockRequest });

        try {
          const res = await evaluateSafety('device_set_brightness', '80');
          expect(mockRequest).toHaveBeenCalledTimes(1);
          expect(mockRequest.mock.calls[0][0].toolName).toBe('device_set_brightness');
          expect(res).toEqual({ status: 'success', result: 'Approved' });
        } finally {
          useSafetyStore.setState({ requestApproval: originalRequest });
        }
      });

      it('should allow device_set_volume automatically with default set_volume tier', async () => {
        const res = await evaluateSafety('device_set_volume', '50');
        expect(res.status).toBe('success');
        expect(res.result).toBe('Allowed automatically');
      });

      it('should allow benign device_open_app automatically with default open_app tier', async () => {
        const res = await evaluateSafety('device_open_app', 'Spotify');
        expect(res.status).toBe('success');
        expect(res.result).toBe('Allowed automatically');
      });
    });
  });

  describe('classifyAction edge cases', () => {
    it('should classify every secret-flavored typed value as passwords_otps', () => {
      expect(classifyAction('device_type', 'field', 'my otp 123456')).toBe('passwords_otps');
      expect(classifyAction('device_type', 'field', 'pin 4321')).toBe('passwords_otps');
      expect(classifyAction('device_type', 'field', 'enter your credentials')).toBe('passwords_otps');
      expect(classifyAction('device_type', 'field', 'verification code: 998877')).toBe('passwords_otps');
    });

    it('should not let non-secret values escalate base UI actions (negative)', () => {
      expect(classifyAction('device_type', 'search box', 'hello world')).toBe('type');
      expect(classifyAction('device_tap', 'delete folder')).toBe('tap');
    });

    it('should fall back to tap for unknown tools (negative)', () => {
      expect(classifyAction('device_unknown_tool', 'whatever')).toBe('tap');
    });

    it('should classify plain app launches as open_app (negative)', () => {
      expect(classifyAction('device_open_app', 'Spotify')).toBe('open_app');
    });
  });

  describe('SM-5 SafetyTask isolation, timeout tokens & state_receipt telemetry (ISM-06)', () => {
    beforeEach(() => {
      const { useSafetyStore, clearSafetyStateReceipts } = require('../store/useSafetyStore');
      useSafetyStore.getState().cancelPending('test reset', 'test_reset');
      clearSafetyStateReceipts();
    });

    it('stores only serializable data in Zustand and isolates resolvers in module map', async () => {
      const {
        useSafetyStore,
        clearSafetyStateReceipts,
        getSafetyStateReceipts,
        hasPendingSafetyResolver,
        getPendingSafetyResolverCount,
      } = require('../store/useSafetyStore');

      clearSafetyStateReceipts();
      const promise = useSafetyStore.getState().requestApproval({
        toolName: 'device_sms',
        target: '+15550001',
        value: 'hi',
        conversationId: 'conv-sm5-1',
        taskToken: 'tok-sm5-1',
      });

      const pending = useSafetyStore.getState().pendingTask;
      expect(pending).not.toBeNull();
      expect(pending.phase).toBe('awaiting_user');
      expect(pending.taskId).toBe('tok-sm5-1');
      expect('resolve' in pending).toBe(false);
      // Must be cleanly JSON-serializable without losing fields
      expect(JSON.parse(JSON.stringify(pending)).taskId).toBe('tok-sm5-1');
      expect(hasPendingSafetyResolver('tok-sm5-1')).toBe(true);
      expect(getPendingSafetyResolverCount()).toBe(1);

      useSafetyStore.getState().resolvePending('success', 'User approved');
      const res = await promise;
      expect(res).toEqual({ status: 'success', result: 'User approved' });
      expect(useSafetyStore.getState().pendingTask).toBeNull();
      expect(hasPendingSafetyResolver('tok-sm5-1')).toBe(false);
      expect(getPendingSafetyResolverCount()).toBe(0);

      const receipts = getSafetyStateReceipts();
      expect(receipts.map((r: { to_phase: string }) => r.to_phase)).toEqual([
        'awaiting_user',
        'approved',
        'resolved',
      ]);
    });

    it('auto-resolves with timeout error when user approval is not granted before deadline', async () => {
      const {
        useSafetyStore,
        clearSafetyStateReceipts,
        getSafetyStateReceipts,
        hasPendingSafetyResolver,
      } = require('../store/useSafetyStore');

      clearSafetyStateReceipts();
      const promise = useSafetyStore.getState().requestApproval({
        toolName: 'device_call',
        target: '+15550002',
        conversationId: 'conv-sm5-timeout',
        taskToken: 'tok-sm5-timeout',
        timeoutMs: 25,
      });

      const res = await promise;
      expect(res).toEqual({ status: 'error', result: 'Approval timed out' });
      expect(useSafetyStore.getState().pendingTask).toBeNull();
      expect(hasPendingSafetyResolver('tok-sm5-timeout')).toBe(false);

      const receipts = getSafetyStateReceipts();
      expect(receipts.some((r: { event: string }) => r.event === 'timeout')).toBe(true);
    });

    it('supersedes an active request cleanly and avoids stale resolveByTaskId clobbering', async () => {
      const {
        useSafetyStore,
        hasPendingSafetyResolver,
        getPendingSafetyResolverCount,
      } = require('../store/useSafetyStore');

      const firstPromise = useSafetyStore.getState().requestApproval({
        toolName: 'device_click',
        target: 'first',
        conversationId: 'conv-sup-1',
        taskToken: 'tok-sup-1',
      });

      expect(useSafetyStore.getState().resolveByTaskId('tok-wrong', 'success', 'nope')).toBe(false);
      expect(useSafetyStore.getState().pendingTask?.taskId).toBe('tok-sup-1');

      const secondPromise = useSafetyStore.getState().requestApproval({
        toolName: 'device_click',
        target: 'second',
        conversationId: 'conv-sup-2',
        taskToken: 'tok-sup-2',
      });

      const firstRes = await firstPromise;
      expect(firstRes).toEqual({ status: 'error', result: 'Superseded by new safety request' });
      expect(hasPendingSafetyResolver('tok-sup-1')).toBe(false);
      expect(hasPendingSafetyResolver('tok-sup-2')).toBe(true);
      expect(getPendingSafetyResolverCount()).toBe(1);

      expect(useSafetyStore.getState().resolveByTaskId('tok-sup-2', 'success', 'Approved')).toBe(true);
      expect(useSafetyStore.getState().resolveByTaskId('tok-sup-2', 'error', 'Ignored')).toBe(false);
      expect(await secondPromise).toEqual({ status: 'success', result: 'Approved' });
      expect(getPendingSafetyResolverCount()).toBe(0);
    });

    it('clamps non-finite timeoutMs and caps state_receipt ring buffer at 200', async () => {
      const {
        useSafetyStore,
        emitSafetyStateReceipt,
        getSafetyStateReceipts,
      } = require('../store/useSafetyStore');

      const p = useSafetyStore.getState().requestApproval({
        toolName: 'device_click',
        conversationId: 'conv-inf',
        taskToken: 'tok-inf',
        timeoutMs: Number.POSITIVE_INFINITY,
      });
      const pending = useSafetyStore.getState().pendingTask;
      expect(Number.isFinite(pending.expiresAt)).toBe(true);
      useSafetyStore.getState().cancelPending('done', 'test_cancel');
      expect(await p).toEqual({ status: 'error', result: 'done' });

      for (let i = 0; i < 250; i++) {
        emitSafetyStateReceipt(`t-${i}`, 'conv-cap', 'evaluating', 'approved', 'cap_test');
      }
      const receipts = getSafetyStateReceipts();
      expect(receipts.length).toBe(200);
      expect(receipts[receipts.length - 1].task_id).toBe('t-249');
    });

    it('emits correlated task_id and terminal resolved receipts on token-less evaluateSafety', async () => {
      const { getSafetyStateReceipts } = require('../store/useSafetyStore');

      const res = await evaluateSafety('device_screenshot', undefined, undefined, undefined, 'conv-tokless');
      expect(res.status).toBe('success');

      const receipts = getSafetyStateReceipts();
      expect(receipts.length).toBe(2);
      expect(receipts[0].task_id).toBe(receipts[1].task_id);
      expect(receipts.map((r: { to_phase: string }) => r.to_phase)).toEqual(['approved', 'resolved']);
    });
  });
});
