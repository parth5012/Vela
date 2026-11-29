import React from 'react';
import renderer, { act } from 'react-test-renderer';
import TasksScreen from '../app/tasks';
import { tasks, taskRuns, TaskEntity, TaskRunEntity } from '../db/schema';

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
    last_run: 1700000000,
    next_run: 1700086400,
    created_at: 1690000000,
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
    last_run: null,
    next_run: null,
    created_at: 1690000000,
  },
];

const mockRuns: TaskRunEntity[] = [
  {
    id: 'run-recent-1',
    task_id: 'task-cron-1',
    status: 'completed',
    started_at: 1700000000,
    completed_at: 1700000010,
    output: 'Processed 5 feeds successfully',
  },
];

const mockInsertValues = jest.fn(async () => {});
const mockInsert = jest.fn().mockReturnValue({ values: mockInsertValues });
const mockUpdateSet = jest.fn().mockReturnValue({ where: jest.fn(async () => {}) });
const mockUpdate = jest.fn().mockReturnValue({ set: mockUpdateSet });
const mockWhere = jest.fn(async () => mockRuns);
const mockSelectFrom = jest.fn((table?: any) => {
  const rows = table === taskRuns ? mockRuns : mockTasks;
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

describe('Task Management Full UI Blackbox Tests (#1170)', () => {
  let mounted: any;

  afterEach(async () => {
    if (mounted) {
      await act(async () => {
        mounted.unmount();
      });
      mounted = null;
    }
    jest.clearAllMocks();
  });

  it('renders custom cron schedule label on task cards', async () => {
    await act(async () => {
      mounted = renderer.create(<TasksScreen />);
    });
    const texts = allTexts(mounted.root);
    expect(texts.some((t) => t.includes('At 09:00 on weekdays') || t.includes('0 9 * * 1-5'))).toBe(true);
  });

  it('renders status badges with active and paused lifecycle states', async () => {
    await act(async () => {
      mounted = renderer.create(<TasksScreen />);
    });
    const texts = allTexts(mounted.root);
    expect(texts.some((t) => t.includes('ACTIVE'))).toBe(true);
    expect(texts.some((t) => t.includes('PAUSED'))).toBe(true);
  });

  it('renders recent task notification banner card when a recent run exists', async () => {
    await act(async () => {
      mounted = renderer.create(<TasksScreen />);
    });
    const texts = allTexts(mounted.root);
    // Notification card displays recent task execution info, outcome, and logs action
    expect(texts.some((t) => t.includes('Recent Run Notification'))).toBe(true);
    expect(texts.some((t) => t.includes('Daily Digest Cron') && t.includes('Processed 5 feeds successfully'))).toBe(true);
    expect(texts.some((t) => t.includes('SUCCESS'))).toBe(true);
    expect(texts.some((t) => t.includes('View Run Logs'))).toBe(true);
  });

  it('supports custom cron schedule input in the task creation form', async () => {
    await act(async () => {
      mounted = renderer.create(<TasksScreen />);
    });

    // Find and press "+ Add Task" button (fail explicitly if absent/non-pressable)
    const addButton = mounted.root.find(
      (n: any) => n.props?.accessibilityLabel === 'Create task' || n.props?.accessibilityLabel === '+ Add Task' || (n.type === 'Text' && n.children?.includes('+ Add Task'))
    );
    let pressable = addButton;
    while (pressable && !pressable.props?.onPress) pressable = pressable.parent;
    expect(pressable?.props?.onPress).toBeDefined();
    await act(async () => {
      pressable.props.onPress();
    });

    // Select the custom recurrence pill
    const customPill = mounted.root.find((n: any) => n.props?.accessibilityLabel === 'custom');
    let customPressable = customPill;
    while (customPressable && !customPressable.props?.onPress) customPressable = customPressable.parent;
    expect(customPressable?.props?.onPress).toBeDefined();
    await act(async () => {
      customPressable.props.onPress();
    });

    const cronInput = mounted.root.find(
      (n: any) => n.type === 'TextInput' && n.props?.accessibilityLabel === 'Custom cron expression'
    );
    expect(cronInput).toBeDefined();
  });
});
