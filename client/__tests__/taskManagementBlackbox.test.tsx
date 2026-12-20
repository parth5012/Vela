import React from 'react';
import { Alert, Switch } from 'react-native';
import renderer, { act } from 'react-test-renderer';
import TasksScreen from '../app/tasks';
import { tasks, taskRuns, TaskEntity, TaskRunEntity } from '../db/schema';
import { useConfigStore } from '../store/useConfigStore';
import * as backgroundTasks from '../utils/backgroundTasks';

jest.setTimeout(30_000);

jest.mock('expo-router', () => ({
  useRouter: () => ({
    push: jest.fn(),
    replace: jest.fn(),
    back: jest.fn(),
  }),
}));

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);

jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn(async () => null),
  setItemAsync: jest.fn(async () => {}),
  deleteItemAsync: jest.fn(async () => {}),
}));

const now = Date.now();

const mockTasks: TaskEntity[] = [
  {
    id: 'task-cron-1',
    title: 'Daily Digest Cron',
    description: 'Summarize news on weekdays',
    status: 'active',
    recurrence_rule: '0 9 * * 1-5',
    linked_agent: 'personal assistant',
    task_prompt: 'Summarize morning news',
    connection_mode: 'local',
    last_run: now - 3_600_000,
    next_run: now + 86_400_000,
    created_at: 1690000000,
    updated_at: 1690000000,
  },
  {
    id: 'task-preset-2',
    title: 'Hourly Sync Task',
    description: 'Sync files hourly',
    status: 'paused',
    recurrence_rule: '1h',
    linked_agent: 'personal assistant',
    task_prompt: 'Sync files',
    connection_mode: null,
    last_run: 1700000000,
    next_run: null,
    created_at: 1690000000,
    updated_at: 1690000000,
  },
];

const mockRuns: TaskRunEntity[] = [
  {
    id: 'run-recent-1',
    task_id: 'task-cron-1',
    status: 'completed',
    started_at: now - 60_000,
    completed_at: now - 50_000,
    output: 'Processed 5 feeds successfully',
  },
  {
    id: 'run-failed-2',
    task_id: 'task-preset-2',
    status: 'failed',
    started_at: now - 120_000,
    completed_at: now - 115_000,
    output: 'Sync failed: timeout',
  },
];

const mockInsertValues = jest.fn(async () => {});
const mockInsert = jest.fn().mockReturnValue({ values: mockInsertValues });
const mockUpdateWhere = jest.fn(async () => {});
const mockUpdateSet = jest.fn().mockReturnValue({ where: mockUpdateWhere });
const mockUpdate = jest.fn().mockReturnValue({ set: mockUpdateSet });
const mockWhere = jest.fn(async (expr: any) => {
  const chunks: any[] = Array.isArray(expr?.queryChunks) ? expr.queryChunks : [];
  const taskIdChunk = chunks.find((c) => c && typeof c === 'object' && 'value' in c && typeof c.value === 'string');
  if (taskIdChunk) {
    return mockRuns.filter((r) => r.task_id === taskIdChunk.value);
  }
  return mockRuns;
});
const mockSelectFrom = jest.fn((table?: any) => {
  const rows = table === taskRuns ? mockRuns : table === tasks ? mockTasks : mockTasks;
  return Object.assign(Promise.resolve(rows), { where: mockWhere });
});
const mockSelect = jest.fn().mockReturnValue({
  from: mockSelectFrom,
});

jest.mock('../db/client', () => {
  const client = {
    select: () => mockSelect(),
    insert: (...args: any[]) => mockInsert(...args),
    update: (...args: any[]) => mockUpdate(...args),
    delete: () => ({ where: jest.fn(async () => {}) }),
  };
  return {
    __esModule: true,
    db: client,
    expoDb: {},
    initializeDatabase: jest.fn(async () => {}),
    default: client,
  };
});

jest.mock('../hooks/useAgents', () => ({
  useAgents: () => [
    { id: 'personal assistant', name: 'Personal Assistant', icon: '🤖' },
  ],
}));

jest.mock('../utils/taskRunner', () => ({
  runTask: jest.fn(async () => 'mock output'),
}));

function allTexts(root: any): string[] {
  return root
    .findAll((n: any) => n.type === 'Text')
    .map((n: any) => (Array.isArray(n.children) ? n.children.join('') : String(n.children || '')));
}

async function flushUntil(
  condition: () => boolean,
  { timeoutMs = 5000, intervalMs = 10 }: { timeoutMs?: number; intervalMs?: number } = {}
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  let ok = condition();
  while (!ok && Date.now() < deadline) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, intervalMs));
    });
    ok = condition();
  }
  return ok;
}

describe('Task Management Full UI Blackbox Tests (#1170)', () => {
  let mounted: any;

  beforeEach(() => {
    act(() => {
      useConfigStore.setState({ taskHistoryRetention: 20 });
    });
  });

  afterEach(async () => {
    if (mounted) {
      await act(async () => {
        mounted.unmount();
      });
      mounted = null;
    }
    jest.clearAllMocks();
    jest.restoreAllMocks();
  });

  it('renders custom cron schedule label and scheduled next run on task cards', async () => {
    await act(async () => {
      mounted = renderer.create(<TasksScreen />);
    });
    expect(await flushUntil(() => allTexts(mounted.root).some((t) => t.includes('Daily Digest Cron')))).toBe(true);
    const texts = allTexts(mounted.root);
    expect(texts.some((t) => t.includes('At 09:00 on weekdays (UTC)'))).toBe(true);
    expect(texts.some((t) => t.includes('⏭') && t.includes('(UTC)'))).toBe(true);
  });

  it('renders status badges with active, paused, success, and failed states', async () => {
    await act(async () => {
      mounted = renderer.create(<TasksScreen />);
    });
    expect(await flushUntil(() => allTexts(mounted.root).some((t) => t.includes('Daily Digest Cron')))).toBe(true);
    const texts = allTexts(mounted.root);
    expect(texts.some((t) => t === 'ACTIVE')).toBe(true);
    expect(texts.some((t) => t === 'PAUSED')).toBe(true);
    expect(texts.some((t) => t === 'SUCCESS')).toBe(true);
    expect(texts.some((t) => t === 'FAILED')).toBe(true);
  });

  it('renders recent task notification banner card and supports dismissal and View Run Logs', async () => {
    await act(async () => {
      mounted = renderer.create(<TasksScreen />);
    });
    expect(await flushUntil(() => allTexts(mounted.root).some((t) => t.includes('Recent Run Notification')))).toBe(true);
    const texts = allTexts(mounted.root);
    expect(texts.some((t) => t.includes('Daily Digest Cron') && t.includes('Processed 5 feeds successfully'))).toBe(true);
    expect(texts.some((t) => t.includes('SUCCESS'))).toBe(true);
    expect(texts.some((t) => t.includes('View Run Logs'))).toBe(true);

    // Open logs from banner
    const viewLogsBtn = mounted.root.find((n: any) => n.props?.accessibilityLabel === 'View run logs');
    await act(async () => {
      await viewLogsBtn.props.onPress();
    });
    expect(await flushUntil(() => allTexts(mounted.root).some((t) => t.includes('Execution Run History')))).toBe(true);
    expect(allTexts(mounted.root).some((t) => t.includes('Retention: last 20 runs'))).toBe(true);
    expect(
      allTexts(mounted.root).some((t) =>
        t.includes('Lowering retention deletes older runs across all tasks immediately.')
      )
    ).toBe(true);

    // Change retention to 10 via detail modal control and verify all tasks are pruned
    const pruneSpy = jest.spyOn(backgroundTasks, 'pruneTaskRuns').mockResolvedValue(undefined);
    const keep10 = mounted.root.find((n: any) => n.props?.accessibilityLabel === 'Keep 10 runs');
    await act(async () => {
      await keep10.props.onPress();
    });
    expect(useConfigStore.getState().taskHistoryRetention).toBe(10);
    expect(pruneSpy).toHaveBeenCalledWith('task-cron-1', 10);
    expect(pruneSpy).toHaveBeenCalledWith('task-preset-2', 10);

    // Close detail modal, then dismiss notification
    const closeBtn = mounted.root.find((n: any) => n.props?.label === 'Close Details');
    await act(async () => {
      closeBtn.props.onPress();
    });
    const dismissBtn = mounted.root.find((n: any) => n.props?.accessibilityLabel === 'Dismiss notification');
    await act(async () => {
      dismissBtn.props.onPress();
    });
    expect(allTexts(mounted.root).some((t) => t.includes('Recent Run Notification'))).toBe(false);
  });

  it('supports custom cron schedule input, rejects impossible cron, and persists valid cron', async () => {
    const alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    await act(async () => {
      mounted = renderer.create(<TasksScreen />);
    });
    expect(await flushUntil(() => allTexts(mounted.root).some((t) => t.includes('Daily Digest Cron')))).toBe(true);

    const addButton = mounted.root.find(
      (n: any) => n.props?.label === '+ Add Task' || n.props?.accessibilityLabel === 'Create task'
    );
    expect(addButton.props?.onPress).toBeDefined();
    await act(async () => {
      addButton.props.onPress();
    });

    const customPill = mounted.root.find((n: any) => n.props?.accessibilityLabel === 'custom');
    expect(customPill.props?.onPress).toBeDefined();
    await act(async () => {
      customPill.props.onPress();
    });

    const cronInput = mounted.root.find(
      (n: any) => n.type === 'TextInput' && n.props?.accessibilityLabel === 'Custom cron expression'
    );
    expect(cronInput).toBeDefined();

    const textInputs = mounted.root.findAllByType('TextInput' as any);
    const titleInput = textInputs.find((i: any) => i.props.placeholder?.includes('scheduled task'));
    const promptInput = textInputs.find((i: any) => i.props.placeholder?.includes('instructions'));
    await act(async () => {
      titleInput?.props.onChangeText('Cron Job');
      promptInput?.props.onChangeText('Run cron job');
      cronInput.props.onChangeText('0 0 31 2 *');
    });

    const saveBtn = mounted.root.find((n: any) => n.props?.label === 'Save Task');
    await act(async () => {
      await saveBtn.props.onPress();
    });
    expect(alertSpy).toHaveBeenCalledWith('Validation Error', 'This cron expression never matches a valid calendar date.');
    expect(mockInsert).not.toHaveBeenCalled();

    await act(async () => {
      cronInput.props.onChangeText('0/15 * * * *');
    });
    await act(async () => {
      await saveBtn.props.onPress();
    });
    expect(mockInsert).toHaveBeenCalledTimes(1);
    expect(mockInsertValues).toHaveBeenCalledWith(
      expect.objectContaining({
        recurrence_rule: '0/15 * * * *',
        next_run: expect.any(Number),
      })
    );
  });

  it('unpauses a paused task with stale last_run and schedules next_run in the future', async () => {
    await act(async () => {
      mounted = renderer.create(<TasksScreen />);
    });
    expect(await flushUntil(() => allTexts(mounted.root).some((t) => t.includes('Hourly Sync Task')))).toBe(true);

    const switches = mounted.root.findAllByType(Switch);
    expect(switches.length).toBe(2);
    const beforeCall = Date.now();
    await act(async () => {
      await switches[1].props.onValueChange(true);
    });

    expect(mockUpdateSet).toHaveBeenCalledWith(
      expect.objectContaining({
        status: 'active',
        next_run: expect.any(Number),
      })
    );
    const updateArg = mockUpdateSet.mock.calls[0][0];
    expect(updateArg.next_run).toBeGreaterThan(beforeCall);
  });
});
