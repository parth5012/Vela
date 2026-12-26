import React, { useState, useEffect, useRef } from 'react';
import { View, Text, ScrollView, Modal, Switch, ActivityIndicator, Alert, TextInput, Platform } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import Svg, { Path } from 'react-native-svg';
import PressableScale from '../components/ui/PressableScale';
import db, { initializeDatabase } from '../db/client';
import { tasks, taskRuns, TaskEntity, TaskRunEntity } from '../db/schema';
import { ConnectionMode, resolveConnectionMode } from '../types/connection';
import { eq } from 'drizzle-orm';
import { AuroraScreen, Card, PrimaryButton } from '../components/ui/settingsKit';
import { useAurora } from '../hooks/useAurora';
import { isDarkTheme } from '../utils/theme';
import { calculateNextRun, pruneTaskRuns } from '../utils/backgroundTasks';
import { isValidCron, describeCron, isCronRule, calculateNextCronRun } from '../utils/cron';
import { runTask } from '../utils/taskRunner';
import { isUserVisibleTask } from '../utils/checkinScheduler';
import { useAgents } from '../hooks/useAgents';
import { useConfigStore } from '../store/useConfigStore';
import { styles } from '../styles/tasksStyles';
import { generateUuidV4 } from '../utils/uuid';
import { formatDurationMs } from '../utils/metricsFormat';

const RECENT_RUN_WINDOW_MS = 24 * 60 * 60 * 1000;
const RETENTION_OPTIONS = [10, 20, 50, 100] as const;
const CONNECTION_MODE_OPTIONS: readonly { value: ConnectionMode | null; label: string }[] = [
  { value: null, label: 'App default' },
  { value: 'server', label: 'Server' },
  { value: 'local', label: 'Local' },
  { value: 'cloud', label: 'Cloud' },
];

const getStatusPalette = (dark: boolean) => ({
  success: { bg: 'rgba(16, 185, 129, 0.15)', fg: dark ? '#10b981' : '#047857' },
  running: { bg: 'rgba(59, 130, 246, 0.15)', fg: dark ? '#3b82f6' : '#1d4ed8' },
  danger: { bg: 'rgba(239, 68, 68, 0.15)', fg: dark ? '#ef4444' : '#b91c1c' },
});

const getOutcomeBadgeProps = (status: TaskRunEntity['status'] | string, dark: boolean) => {
  const palette = getStatusPalette(dark);
  const isCompleted = status === 'completed';
  const isRunning = status === 'running';
  const tone = isCompleted ? palette.success : isRunning ? palette.running : palette.danger;
  return {
    label: isCompleted ? 'SUCCESS' : status.toUpperCase(),
    backgroundColor: tone.bg,
    color: tone.fg,
  };
};

const getRunFallbackCopy = (status: TaskRunEntity['status'] | string) => {
  if (status === 'running') return 'Task is currently running.';
  if (status === 'failed') return 'Task execution failed.';
  return 'Task execution completed.';
};

const formatRunTimestamp = (timestamp: number): string => {
  const date = new Date(timestamp);
  const now = new Date();
  const isSameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();
  if (isSameDay) {
    return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }
  return date.toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
};

const formatNextRun = (timestamp: number, recurrenceRule: string): string => {
  if (isCronRule(recurrenceRule)) {
    const formatted = new Date(timestamp).toLocaleString([], {
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      timeZone: 'UTC',
    });
    return `${formatted} (UTC)`;
  }
  return new Date(timestamp).toLocaleString([], {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
};

export default function TasksScreen() {
  const { colors, sizes, aurora, theme } = useAurora();
  const darkTheme = isDarkTheme(theme);
  const statusPalette = getStatusPalette(darkTheme);
  const appConnectionMode = useConfigStore((s) => s.connectionMode);
  const taskHistoryRetention = useConfigStore((s) => s.taskHistoryRetention) ?? 20;
  const setTaskHistoryRetention = useConfigStore((s) => s.setTaskHistoryRetention);

  const [activeFilter, setActiveFilter] = useState<'all' | 'active' | 'paused'>('all');
  const [taskList, setTaskList] = useState<TaskEntity[]>([]);
  const [loading, setLoading] = useState(true);
  const [latestRunsByTask, setLatestRunsByTask] = useState<Record<string, TaskRunEntity>>({});
  const [recentRun, setRecentRun] = useState<TaskRunEntity | null>(null);
  const [dismissedNotificationId, setDismissedNotificationId] = useState<string | null>(null);

  // Form State
  const [isFormModalVisible, setIsFormModalVisible] = useState(false);
  const [editingTask, setEditingTask] = useState<TaskEntity | null>(null);
  const [formTitle, setFormTitle] = useState('');
  const [formDescription, setFormDescription] = useState('');
  const [formRecurrence, setFormRecurrence] = useState<string>('24h');
  const [customCronInput, setCustomCronInput] = useState('0 9 * * 1-5');
  const [formPrompt, setFormPrompt] = useState('');
  const [formAgent, setFormAgent] = useState('personal assistant');
  const [formConnectionMode, setFormConnectionMode] = useState<ConnectionMode | null>(null);
  // #357: shared DB-backed agent selector — no local copy, no second fetch.
  const agents = useAgents();

  // Detail/Run History State
  const [selectedTask, setSelectedTask] = useState<TaskEntity | null>(null);
  const [taskRunHistory, setTaskRunHistory] = useState<TaskRunEntity[]>([]);
  const [runningTaskId, setRunningTaskId] = useState<string | null>(null);
  const [loadingHistory, setLoadingHistory] = useState(false);
  const isMounted = useRef(true);
  const selectedTaskIdRef = useRef<string | null>(null);

  useEffect(() => {
    isMounted.current = true;
    loadTasks();
    return () => {
      isMounted.current = false;
    };
  }, []);

  const loadTasks = async () => {
    try {
      setLoading(true);
      if (db) {
        await initializeDatabase().catch(() => {});
        const result = await db.select().from(tasks);
        if (!isMounted.current) return;
        // Scheduler rows (description = vela:checkin) run headless; keep them out of the user list.
        const userTasks = result.filter(isUserVisibleTask);
        setTaskList(userTasks);

        try {
          const runs = await db.select().from(taskRuns);
          if (!isMounted.current) return;
          const visibleTaskIds = new Set(userTasks.map((t: TaskEntity) => t.id));
          const visibleRuns = runs.filter((r: TaskRunEntity) => visibleTaskIds.has(r.task_id));
          const runMap: Record<string, TaskRunEntity> = {};
          const sortedRuns = [...visibleRuns].sort((a, b) => Number(b.started_at) - Number(a.started_at));
          if (sortedRuns.length > 0) {
            const latest = sortedRuns[0];
            const isRecent = Date.now() - Number(latest.started_at) < RECENT_RUN_WINDOW_MS;
            setRecentRun(isRecent ? latest : null);
            for (const run of sortedRuns) {
              if (!runMap[run.task_id]) {
                runMap[run.task_id] = run;
              }
            }
          } else {
            setRecentRun(null);
          }
          setLatestRunsByTask(runMap);
        } catch (runErr) {
          console.warn('[tasks] Failed to load latest runs:', runErr);
        }
      }
    } catch (error) {
      console.error('Failed to load tasks:', error);
    } finally {
      if (isMounted.current) {
        setLoading(false);
      }
    }
  };

  const loadRunHistory = async (taskId: string, retentionOverride?: number) => {
    try {
      setLoadingHistory(true);
      if (db) {
        const runs = await db.select().from(taskRuns).where(eq(taskRuns.task_id, taskId));
        if (!isMounted.current || selectedTaskIdRef.current !== taskId) return;
        const rawRetention = retentionOverride ?? useConfigStore.getState().taskHistoryRetention;
        const limit =
          typeof rawRetention === 'number' && Number.isFinite(rawRetention)
            ? Math.max(1, Math.floor(rawRetention))
            : 20;
        const sortedRuns = [...runs].sort((a, b) => Number(b.started_at) - Number(a.started_at));
        setTaskRunHistory(sortedRuns.slice(0, limit));
      }
    } catch (error) {
      console.error('Failed to load run history:', error);
    } finally {
      if (isMounted.current && selectedTaskIdRef.current === taskId) {
        setLoadingHistory(false);
      }
    }
  };

  const handleOpenForm = (task: TaskEntity | null = null) => {
    if (task) {
      setEditingTask(task);
      setFormTitle(task.title);
      setFormDescription(task.description || '');
      if (isCronRule(task.recurrence_rule)) {
        setFormRecurrence('custom');
        setCustomCronInput(task.recurrence_rule);
      } else {
        setFormRecurrence(task.recurrence_rule);
        setCustomCronInput('0 9 * * 1-5');
      }
      setFormPrompt(task.task_prompt);
      setFormAgent(task.linked_agent || 'personal assistant');
      setFormConnectionMode(task.connection_mode ?? null);
    } else {
      setEditingTask(null);
      setFormTitle('');
      setFormDescription('');
      setFormRecurrence('24h');
      setCustomCronInput('0 9 * * 1-5');
      setFormPrompt('');
      setFormAgent('personal assistant');
      setFormConnectionMode(null);
    }
    setIsFormModalVisible(true);
  };

  const handleSaveTask = async () => {
    if (!formTitle.trim()) {
      Alert.alert('Validation Error', 'Title is required.');
      return;
    }
    if (!formPrompt.trim()) {
      Alert.alert('Validation Error', 'Task prompt is required.');
      return;
    }

    let effectiveRecurrence = formRecurrence;
    if (formRecurrence === 'custom') {
      const trimmedCron = customCronInput.trim();
      if (!isValidCron(trimmedCron)) {
        Alert.alert('Validation Error', 'Please enter a valid 5-field cron expression (e.g. 0 9 * * 1-5).');
        return;
      }
      if (calculateNextCronRun(trimmedCron, Date.now()) === null) {
        Alert.alert('Validation Error', 'This cron expression never matches a valid calendar date.');
        return;
      }
      effectiveRecurrence = trimmedCron;
    }

    try {
      if (!db) return;
      await initializeDatabase().catch(() => {});

      const now = Date.now();
      if (editingTask) {
        const nextRunTime = editingTask.status === 'active'
          ? calculateNextRun(effectiveRecurrence, now)
          : null;

        if (editingTask.status === 'active' && nextRunTime === null) {
          Alert.alert('Validation Error', 'This cron expression never matches a valid calendar date.');
          return;
        }

        await db.update(tasks)
          .set({
            title: formTitle.trim(),
            description: formDescription.trim(),
            recurrence_rule: effectiveRecurrence,
            task_prompt: formPrompt.trim(),
            linked_agent: formAgent.trim(),
            connection_mode: formConnectionMode,
            next_run: nextRunTime,
          })
          .where(eq(tasks.id, editingTask.id));
      } else {
        const newTask: TaskEntity = {
          id: generateUuidV4(),
          title: formTitle.trim(),
          description: formDescription.trim(),
          recurrence_rule: effectiveRecurrence,
          task_prompt: formPrompt.trim(),
          linked_agent: formAgent.trim(),
          connection_mode: formConnectionMode,
          status: 'active',
          last_run: null,
          next_run: calculateNextRun(effectiveRecurrence, now),
          created_at: now,
          updated_at: now,
        };

        await db.insert(tasks).values(newTask);
      }

      setIsFormModalVisible(false);
      await loadTasks();
    } catch (error) {
      console.error('Failed to save task:', error);
      Alert.alert('Error', 'Failed to save task.');
    }
  };

  const handleDeleteTask = (taskId: string) => {
    const deleteTask = async () => {
      try {
        if (db) {
          await db.delete(tasks).where(eq(tasks.id, taskId));
          loadTasks();
          if (selectedTaskIdRef.current === taskId) {
            selectedTaskIdRef.current = null;
            setSelectedTask(null);
          }
        }
      } catch (err) {
        Alert.alert('Error', 'Failed to delete task.');
      }
    };

    if (Platform.OS === 'web') {
      if (typeof window === 'undefined' || typeof window.confirm !== 'function' || window.confirm('Are you sure you want to delete this task?')) {
        void deleteTask();
      }
      return;
    }

    Alert.alert('Delete Task', 'Are you sure you want to delete this task?', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Delete', style: 'destructive', onPress: () => { void deleteTask(); } },
    ]);
  };

  const handleToggleStatus = async (task: TaskEntity) => {
    try {
      if (!db) return;
      const newStatus = task.status === 'active' ? 'paused' : 'active';
      const now = Date.now();
      const nextRunTime = newStatus === 'active'
        ? calculateNextRun(task.recurrence_rule, now)
        : null;

      if (newStatus === 'active' && nextRunTime === null) {
        Alert.alert('Invalid Schedule', 'This cron expression never matches a valid calendar date.');
        return;
      }

      await db.update(tasks)
        .set({
          status: newStatus,
          next_run: nextRunTime,
        })
        .where(eq(tasks.id, task.id));

      loadTasks();
    } catch (err) {
      Alert.alert('Error', 'Failed to toggle status.');
    }
  };

  const handleTriggerManualRun = async (task: TaskEntity) => {
    if (runningTaskId) return;
    if (!db) return;

    const runId = generateUuidV4();
    const startedAt = Date.now();

    setRunningTaskId(task.id);

    try {
      await db.insert(taskRuns).values({
        id: runId,
        task_id: task.id,
        status: 'running',
        started_at: startedAt,
      });
      // Show the in-flight run on the badge immediately; the final loadTasks()
      // refresh happens in finally after the result is recorded.
      if (isMounted.current) {
        setLatestRunsByTask((prev) => ({
          ...prev,
          [task.id]: {
            id: runId,
            task_id: task.id,
            status: 'running',
            started_at: startedAt,
            completed_at: null,
            output: null,
          },
        }));
      }

      if (selectedTaskIdRef.current === task.id) {
        loadRunHistory(task.id);
      }

      const output = await runTask(task, task.connection_mode);
      await db.update(taskRuns)
        .set({
          status: 'completed',
          completed_at: Date.now(),
          output,
        })
        .where(eq(taskRuns.id, runId));
    } catch (err: unknown) {
      const errObj = err instanceof Error ? err : new Error(String(err));
      const message = errObj.name === 'TypeError' ? 'Network unavailable' : (errObj.message || 'Execution failed');
      Alert.alert('Task failed', message);
      try {
        await db.update(taskRuns)
          .set({
            status: 'failed',
            completed_at: Date.now(),
            output: message,
          })
          .where(eq(taskRuns.id, runId));
      } catch (rowErr) {
        console.warn('[tasks] Failed to record failed run:', rowErr);
      }
    } finally {
      try {
        const nextRunTime = calculateNextRun(task.recurrence_rule, startedAt);
        await db.update(tasks)
          .set({
            last_run: startedAt,
            next_run: nextRunTime,
            ...(nextRunTime === null ? { status: 'paused' as const } : {}),
          })
          .where(eq(tasks.id, task.id));
        await pruneTaskRuns(task.id);
      } catch (scheduleErr) {
        console.warn('[tasks] Failed to advance schedule:', scheduleErr);
      }

      if (isMounted.current) {
        setRunningTaskId(null);
        loadTasks();
        if (selectedTaskIdRef.current === task.id) {
          loadRunHistory(task.id);
        }
      }
    }
  };

  const handleOpenDetail = (task: TaskEntity) => {
    selectedTaskIdRef.current = task.id;
    setSelectedTask(task);
    setTaskRunHistory([]);
    loadRunHistory(task.id);
  };

  const handleCloseDetail = () => {
    selectedTaskIdRef.current = null;
    setSelectedTask(null);
  };

  const handleChangeRetention = async (limit: number) => {
    setTaskHistoryRetention(limit);
    const openTaskId = selectedTaskIdRef.current;
    // Prune across every task, including headless check-in scheduler rows that
    // are intentionally hidden from the visible taskList.
    let taskIds: string[] = taskList.map((t) => t.id);
    if (db) {
      try {
        const allTaskRows = await db.select({ id: tasks.id }).from(tasks);
        taskIds = allTaskRows.map((row: { id: string }) => row.id);
      } catch (err) {
        console.warn('[tasks] Failed to load all task IDs for retention pruning:', err);
      }
    }
    if (openTaskId) taskIds = Array.from(new Set([...taskIds, openTaskId]));
    await Promise.all(taskIds.map((id) => pruneTaskRuns(id, limit)));
    if (isMounted.current && openTaskId && selectedTaskIdRef.current === openTaskId) {
      await loadRunHistory(openTaskId, limit);
    }
  };

  const filteredTasks = taskList.filter((task) => {
    if (activeFilter === 'all') return true;
    return task.status === activeFilter;
  });

  const getRecurrenceLabel = (rule: string) => {
    switch (rule) {
      case '15m': return 'Every 15 minutes';
      case '1h': return 'Every hour';
      case '12h': return 'Every 12 hours';
      case '24h': return 'Daily';
      case 'weekly': return 'Weekly';
      default:
        if (isCronRule(rule)) return `${describeCron(rule)} (UTC)`;
        return rule;
    }
  };

  const isCustomCronValid = isValidCron(customCronInput);
  const isCustomCronSchedulable =
    isFormModalVisible &&
    formRecurrence === 'custom' &&
    isCustomCronValid &&
    calculateNextCronRun(customCronInput, Date.now()) !== null;

  const recentTask = recentRun ? taskList.find((t) => t.id === recentRun.task_id) : null;

  return (
    <AuroraScreen title="Task Scheduler" showHeader={false}>
      {/* Recent Task Run Notification Banner */}
      {recentRun && dismissedNotificationId !== recentRun.id && (
        <View style={[styles.notificationBanner, { backgroundColor: colors.glass, borderColor: colors.glassBorder }]}>
          <View style={styles.notificationHeader}>
            <View style={styles.notificationTitleRow}>
              <Text style={[styles.notificationTitle, { color: colors.text, fontSize: sizes.text, lineHeight: sizes.lineHeight }]}>
                🔔 Recent Run Notification
              </Text>
              {(() => {
                const badge = getOutcomeBadgeProps(recentRun.status, darkTheme);
                return (
                  <Text style={[styles.outcomeBadge, { backgroundColor: badge.backgroundColor, color: badge.color, fontSize: sizes.sub, lineHeight: sizes.subLineHeight }]}>
                    {badge.label}
                  </Text>
                );
              })()}
            </View>
            <PressableScale
              onPress={() => setDismissedNotificationId(recentRun.id)}
              accessibilityLabel="Dismiss notification"
              hitSlop={10}
              style={[styles.notificationBtn, { borderColor: colors.glassBorder }]}
            >
              <Text style={{ color: colors.textMuted, fontSize: sizes.sub, lineHeight: sizes.subLineHeight }}>✕</Text>
            </PressableScale>
          </View>
          <Text
            style={[
              styles.notificationBody,
              { color: colors.textMuted, fontSize: sizes.sub, lineHeight: sizes.subLineHeight, letterSpacing: sizes.letterSpacing },
            ]}
            numberOfLines={2}
          >
            {recentTask ? `${recentTask.title}: ` : ''}{recentRun.output || getRunFallbackCopy(recentRun.status)}
          </Text>
          <View style={styles.notificationActions}>
            <Text style={{ color: colors.textMuted, fontSize: sizes.sub, lineHeight: sizes.subLineHeight }}>
              📅 {formatRunTimestamp(recentRun.started_at)}
            </Text>
            {recentTask && (
              <PressableScale
                onPress={() => handleOpenDetail(recentTask)}
                accessibilityLabel="View run logs"
                style={[styles.notificationBtn, { borderColor: aurora.acc1 + '40', backgroundColor: aurora.acc1 + '1A' }]}
              >
                <Text style={[styles.notificationBtnText, { color: aurora.acc1, fontSize: sizes.sub, lineHeight: sizes.subLineHeight }]}>View Run Logs</Text>
              </PressableScale>
            )}
          </View>
        </View>
      )}

      {/* Filter Tabs */}
      <View style={[styles.filterContainer, { backgroundColor: colors.glass, borderColor: colors.glassBorder }]}>
        {(['all', 'active', 'paused'] as const).map((filter) => {
          const isSelected = activeFilter === filter;
          return (
            <PressableScale
              key={filter}
              onPress={() => setActiveFilter(filter)}
              accessibilityState={{ selected: isSelected }}
              accessibilityLabel={`${filter} tasks`}
              style={({ pressed }) => [
                styles.filterTab,
                {
                  backgroundColor: isSelected ? aurora.acc1 + '1A' : colors.card,
                  borderColor: isSelected ? aurora.acc1 : colors.border,
                  borderWidth: 1,
                },
                pressed && { opacity: 0.85 },
              ]}
            >
              <Text
                style={[
                  styles.filterTabText,
                  { color: isSelected ? aurora.acc1 : colors.textMuted },
                ]}
              >
                {filter.charAt(0).toUpperCase() + filter.slice(1)}
              </Text>
            </PressableScale>
          );
        })}
      </View>

      {/* Main List */}
      <View style={styles.listContainer}>
        {loading ? (
          <ActivityIndicator color={aurora.acc1} style={{ marginVertical: 30 }} />
        ) : filteredTasks.length === 0 ? (
          <View style={styles.emptyContainer}>
            <View style={[styles.emptyIconCircle, { backgroundColor: colors.glass, borderColor: colors.glassBorder }]}>
              <View style={[styles.clockCenter, { borderColor: aurora.acc1 }]}>
                <View style={[styles.clockHourHand, { backgroundColor: aurora.acc1 }]} />
                <View style={[styles.clockMinuteHand, { backgroundColor: aurora.acc1 }]} />
              </View>
            </View>
            <Text style={[styles.emptyHeadline, { color: colors.text }]}>No Scheduled Tasks</Text>
            <Text style={[styles.emptySubtext, { color: colors.textMuted }]}>
              Automate recurring checks, daily briefings, or background device routines.
            </Text>
            <PressableScale
              onPress={() => handleOpenForm()}
              style={[styles.emptyCta, { backgroundColor: aurora.acc1 }]}
              accessibilityLabel="Create task"
              accessibilityRole="button"
            >
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                <Svg width={14} height={14} viewBox="0 0 24 24" fill="none" stroke={aurora.onAccent} strokeWidth={2.8} strokeLinecap="round" strokeLinejoin="round">
                  <Path d="M12 5v14M5 12h14" />
                </Svg>
                <Text style={[styles.emptyCtaText, { color: aurora.onAccent }]}>Add New Task</Text>
              </View>
            </PressableScale>
          </View>
        ) : (
          filteredTasks.map((task) => (
            <Card key={task.id} style={styles.taskCard}>
              <PressableScale onPress={() => handleOpenDetail(task)} style={styles.cardHeader} accessibilityLabel={`Open details for ${task.title}`}>
                <View style={{ flex: 1 }}>
                  <Text style={[styles.taskTitle, { color: colors.text, fontSize: sizes.title }]}>
                    {task.title}
                  </Text>
                  {task.description ? (
                    <Text style={[styles.taskDesc, { color: colors.textMuted }]} numberOfLines={2}>
                      {task.description}
                    </Text>
                  ) : null}
                </View>
                <View style={styles.statusBadgesRow}>
                  <Text style={[styles.badge, { 
                    backgroundColor: task.status === 'active' ? statusPalette.success.bg : statusPalette.danger.bg,
                    color: task.status === 'active' ? statusPalette.success.fg : statusPalette.danger.fg
                  }]}>
                    {task.status.toUpperCase()}
                  </Text>
                  {latestRunsByTask[task.id] && (() => {
                    const badge = getOutcomeBadgeProps(latestRunsByTask[task.id].status, darkTheme);
                    return (
                      <Text style={[styles.outcomeBadge, { backgroundColor: badge.backgroundColor, color: badge.color, fontSize: sizes.sub, lineHeight: sizes.subLineHeight }]}>
                        {badge.label}
                      </Text>
                    );
                  })()}
                </View>
              </PressableScale>

              <View style={[styles.cardMeta, { borderTopColor: colors.glassBorder }]}>
                <Text style={[styles.metaText, { color: colors.textMuted }]}>
                  ⏰ {getRecurrenceLabel(task.recurrence_rule)}
                </Text>
                {task.status === 'active' && task.next_run ? (
                  <Text style={[styles.metaText, { color: colors.textMuted }]}>
                    ⏭ {formatNextRun(task.next_run, task.recurrence_rule)}
                  </Text>
                ) : null}
                <Text style={[styles.metaText, { color: colors.textMuted }]}>
                  🤖 {task.linked_agent || 'personal assistant'}
                </Text>
                <Text style={[styles.metaText, { color: colors.textMuted }]}>
                  🌐 {resolveConnectionMode(task.connection_mode, appConnectionMode)}
                  {task.connection_mode ? '' : ' (app default)'}
                </Text>
                {latestRunsByTask[task.id]?.completed_at ? (
                  <Text style={[styles.metaText, { color: colors.textMuted, fontVariant: ['tabular-nums'] }]}>
                    {`${latestRunsByTask[task.id].status === 'failed' ? 'Failed after' : 'Ran in'} ${formatDurationMs(Math.max(0, (latestRunsByTask[task.id].completed_at ?? 0) - latestRunsByTask[task.id].started_at))}`}
                  </Text>
                ) : null}
              </View>

              <View style={styles.cardActions}>
                <View style={styles.toggleContainer}>
                  <Text style={[styles.toggleLabel, { color: colors.textMuted }]}>Active</Text>
                  <Switch
                    value={task.status === 'active'}
                    onValueChange={() => handleToggleStatus(task)}
                    thumbColor={task.status === 'active' ? aurora.acc1 : '#9f9f9f'}
                    trackColor={{ true: 'rgba(129, 140, 248, 0.3)', false: '#3f3f3f' }}
                  />
                </View>

                <View style={styles.actionsRow}>
                  <PressableScale
                    onPress={() => handleTriggerManualRun(task)}
                    disabled={runningTaskId !== null}
                    accessibilityState={{ busy: runningTaskId === task.id, disabled: runningTaskId !== null }}
                    accessibilityLabel={`Run task ${task.title} now`}
                    style={({ pressed }) => [
                      styles.actionBtn,
                      { backgroundColor: 'rgba(59, 130, 246, 0.15)', borderColor: 'rgba(59, 130, 246, 0.3)' },
                      runningTaskId !== null && runningTaskId !== task.id && { opacity: 0.4 },
                      pressed && { opacity: 0.8 },
                    ]}
                  >
                    {runningTaskId === task.id ? (
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                        <ActivityIndicator size="small" color="#3b82f6" />
                        <Text style={[styles.actionBtnText, { color: '#60a5fa' }]}>Run Now</Text>
                      </View>
                    ) : (
                      <Text style={[styles.actionBtnText, { color: '#60a5fa' }]}>Run Now</Text>
                    )}
                  </PressableScale>

                  <PressableScale
                    onPress={() => handleOpenForm(task)}
                    accessibilityLabel={`Edit task ${task.title}`}
                    style={({ pressed }) => [
                      styles.actionBtn,
                      { backgroundColor: 'rgba(245, 158, 11, 0.15)', borderColor: 'rgba(245, 158, 11, 0.3)' },
                      pressed && { opacity: 0.8 },
                    ]}
                  >
                    <Text style={[styles.actionBtnText, { color: '#fbbf24' }]}>Edit</Text>
                  </PressableScale>

                  <PressableScale
                    onPress={() => handleDeleteTask(task.id)}
                    accessibilityLabel={`Delete task ${task.title}`}
                    style={({ pressed }) => [
                      styles.actionBtn,
                      { backgroundColor: 'rgba(239, 68, 68, 0.15)', borderColor: 'rgba(239, 68, 68, 0.3)' },
                      pressed && { opacity: 0.8 },
                    ]}
                  >
                    <Text style={[styles.actionBtnText, { color: '#f87171' }]}>Delete</Text>
                  </PressableScale>
                </View>
              </View>
            </Card>
          ))
        )}
      </View>

      {filteredTasks.length > 0 && (
        <View style={{ marginVertical: 20 }}>
          <PrimaryButton label="+ Add Task" onPress={() => handleOpenForm(null)} />
        </View>
      )}

      {/* Add / Edit Task Modal */}
      <Modal visible={isFormModalVisible} animationType="slide" transparent>
        <LinearGradient colors={[colors.skyTop, colors.skyBottom]} style={[styles.modalScreen, { paddingVertical: 40 }]}>
          <ScrollView contentContainerStyle={styles.modalScroll}>
            <Text style={[styles.modalTitle, { color: colors.text }]}>
              {editingTask ? 'Edit Task' : 'New Scheduled Task'}
            </Text>

            <View style={styles.inputGroup}>
              <Text style={[styles.inputLabel, { color: colors.textMuted }]}>Task Title</Text>
              <TextInput
                value={formTitle}
                onChangeText={setFormTitle}
                placeholder="Give your scheduled task a name"
                placeholderTextColor={colors.textDark}
                style={[styles.textInput, { color: colors.text, borderColor: colors.glassBorder, backgroundColor: 'rgba(0,0,0,0.25)' }]}
              />
            </View>

            <View style={styles.inputGroup}>
              <Text style={[styles.inputLabel, { color: colors.textMuted }]}>Description (Optional)</Text>
              <TextInput
                value={formDescription}
                onChangeText={setFormDescription}
                placeholder="What does this task do?"
                placeholderTextColor={colors.textDark}
                style={[styles.textInput, { color: colors.text, borderColor: colors.glassBorder, backgroundColor: 'rgba(0,0,0,0.25)' }]}
              />
            </View>

            <View style={styles.inputGroup}>
              <Text style={[styles.inputLabel, { color: colors.textMuted }]}>Recurrence Schedule</Text>
              <View style={styles.recurrencePillsWrap}>
                {['15m', '1h', '12h', '24h', 'weekly', 'custom'].map((r) => (
                  <PressableScale
                    key={r}
                    onPress={() => setFormRecurrence(r)}
                    accessibilityState={{ selected: formRecurrence === r }}
                    accessibilityLabel={r}
                    style={({ pressed }) => [
                      styles.rPillWrap,
                      formRecurrence === r && { backgroundColor: aurora.acc1, borderColor: aurora.acc1 },
                      pressed && { opacity: 0.85 }
                    ]}
                  >
                    <Text style={[styles.rPillText, { color: formRecurrence === r ? aurora.onAccent : colors.textMuted }]}>
                      {r}
                    </Text>
                  </PressableScale>
                ))}
              </View>
              {formRecurrence === 'custom' && (
                <View style={styles.customCronContainer}>
                  <TextInput
                    value={customCronInput}
                    onChangeText={setCustomCronInput}
                    placeholder="0 9 * * 1-5"
                    placeholderTextColor={colors.textDark}
                    accessibilityLabel="Custom cron expression"
                    style={[
                      styles.textInput,
                      {
                        color: colors.text,
                        borderColor: isCustomCronSchedulable ? colors.glassBorder : statusPalette.danger.fg,
                        backgroundColor: 'rgba(0,0,0,0.25)',
                      },
                    ]}
                  />
                  <Text
                    style={[
                      styles.cronHelperText,
                      {
                        color: isCustomCronSchedulable ? statusPalette.success.fg : colors.textMuted,
                        fontSize: sizes.sub,
                        lineHeight: sizes.subLineHeight,
                      },
                    ]}
                  >
                    {isCustomCronSchedulable
                      ? `✓ ${describeCron(customCronInput)} (UTC)`
                      : isCustomCronValid
                      ? 'No valid calendar date matches this cron expression'
                      : '5-field cron (UTC): minute (0-59) hour (0-23) dom (1-31) month (1-12) dow (0-7)'}
                  </Text>
                </View>
              )}
            </View>

            <View style={styles.inputGroup}>
              <Text style={[styles.inputLabel, { color: colors.textMuted }]}>Trigger Agent</Text>
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.recurrencePills}>
                {agents.map((p) => (
                  <PressableScale
                    key={p.id}
                    onPress={() => setFormAgent(p.id)}
                    accessibilityState={{ selected: formAgent === p.id }}
                    accessibilityLabel={p.name}
                    style={({ pressed }) => [
                      styles.rPill,
                      formAgent === p.id && { backgroundColor: aurora.acc1, borderColor: aurora.acc1 },
                      pressed && { opacity: 0.85 }
                    ]}
                  >
                    <Text style={[styles.rPillText, { color: formAgent === p.id ? aurora.onAccent : colors.textMuted }]}>
                      {p.icon} {p.name}
                    </Text>
                  </PressableScale>
                ))}
                {formAgent && !agents.some((p) => p.id === formAgent) ? (
                  <PressableScale
                    onPress={() => setFormAgent(formAgent)}
                    accessibilityState={{ selected: true }}
                    style={({ pressed }) => [
                      styles.rPill,
                      { backgroundColor: aurora.acc1, borderColor: aurora.acc1 },
                      pressed && { opacity: 0.85 }
                    ]}
                  >
                    <Text style={[styles.rPillText, { color: aurora.onAccent }]}>
                      {formAgent} (removed)
                    </Text>
                  </PressableScale>
                ) : null}
              </ScrollView>
            </View>

            <View style={styles.inputGroup}>
              <Text style={[styles.inputLabel, { color: colors.textMuted }]}>Connection Mode</Text>
              <View style={styles.recurrencePills}>
                {CONNECTION_MODE_OPTIONS.map((opt) => (
                  <PressableScale
                    key={opt.label}
                    onPress={() => setFormConnectionMode(opt.value)}
                    accessibilityState={{ selected: formConnectionMode === opt.value }}
                    accessibilityLabel={opt.label}
                    style={({ pressed }) => [
                      styles.rPill,
                      formConnectionMode === opt.value && { backgroundColor: aurora.acc1, borderColor: aurora.acc1 },
                      pressed && { opacity: 0.85 }
                    ]}
                  >
                    <Text style={[styles.rPillText, { color: formConnectionMode === opt.value ? aurora.onAccent : colors.textMuted }]}>
                      {opt.label}
                    </Text>
                  </PressableScale>
                ))}
              </View>
              {formConnectionMode === null && (
                <Text style={{ color: colors.textMuted, fontSize: 11, marginTop: 4 }}>
                  Inherits app mode ({appConnectionMode})
                </Text>
              )}
            </View>

            <View style={styles.inputGroup}>
              <Text style={[styles.inputLabel, { color: colors.textMuted }]}>Task Instructions / Prompt</Text>
              <TextInput
                value={formPrompt}
                onChangeText={setFormPrompt}
                placeholder="Provide instructions to key agent. Runs in background."
                placeholderTextColor={colors.textDark}
                multiline
                numberOfLines={5}
                style={[styles.textArea, { color: colors.text, borderColor: colors.glassBorder, backgroundColor: 'rgba(0,0,0,0.25)' }]}
              />
            </View>

            <View style={styles.modalActions}>
              <View style={{ flex: 1, marginRight: 8 }}>
                <PrimaryButton label="Save Task" onPress={handleSaveTask} />
              </View>
              <PressableScale
                onPress={() => setIsFormModalVisible(false)}
                accessibilityLabel="Cancel"
                style={({ pressed }) => [
                  styles.cancelBtn,
                  { borderColor: colors.glassBorder },
                  pressed && { opacity: 0.85 }
                ]}
              >
                <Text style={{ color: colors.text, fontWeight: 'bold' }}>Cancel</Text>
              </PressableScale>
            </View>
          </ScrollView>
        </LinearGradient>
      </Modal>

      {/* Task Run Detail Modal */}
      <Modal visible={selectedTask !== null} animationType="slide" transparent>
        <LinearGradient colors={[colors.skyTop, colors.skyBottom]} style={[styles.modalScreen, { paddingVertical: 40 }]}>
          {selectedTask && (
            <View style={{ flex: 1, width: '100%' }}>
              <View style={styles.detailHeader}>
                <Text style={[styles.modalTitle, { color: colors.text, marginBottom: 4 }]}>
                  {selectedTask.title}
                </Text>
                <Text style={{ color: colors.textMuted, fontSize: 13, marginBottom: 12 }}>
                  {selectedTask.description || 'No description provided.'}
                </Text>
                <View style={[styles.detailMetaRow, { borderBottomColor: colors.glassBorder }]}>
                  <Text style={{ color: colors.textMuted, fontSize: 13 }}>
                    Repeat: <Text style={{ color: colors.text }}>{getRecurrenceLabel(selectedTask.recurrence_rule)}</Text>
                  </Text>
                  <Text style={{ color: colors.textMuted, fontSize: 13 }}>
                    Agent: <Text style={{ color: colors.text }}>{selectedTask.linked_agent || 'personal assistant'}</Text>
                  </Text>
                  <Text style={{ color: colors.textMuted, fontSize: 13 }}>
                    Mode: <Text style={{ color: colors.text }}>{resolveConnectionMode(selectedTask.connection_mode, appConnectionMode)}</Text>
                    {selectedTask.connection_mode ? '' : ' (app default)'}
                  </Text>
                </View>
              </View>

              <View style={styles.historyHeaderRow}>
                <Text style={[styles.historyTitle, { color: colors.text, paddingHorizontal: 0 }]}>Execution Run History</Text>
                <Text style={[styles.historyRetentionText, { color: colors.textMuted, fontSize: sizes.sub, lineHeight: sizes.subLineHeight }]}>
                  Retention: last {taskHistoryRetention} runs
                </Text>
              </View>
              <View style={[styles.retentionControlsRow, { paddingHorizontal: 20, marginBottom: 4 }]}>
                <Text style={[styles.historyRetentionText, { color: colors.textMuted, fontSize: sizes.sub, lineHeight: sizes.subLineHeight }]}>
                  Keep:
                </Text>
                {RETENTION_OPTIONS.map((opt) => {
                  const selected = taskHistoryRetention === opt;
                  return (
                    <PressableScale
                      key={opt}
                      onPress={() => handleChangeRetention(opt)}
                      accessibilityLabel={`Keep ${opt} runs`}
                      accessibilityState={{ selected }}
                      hitSlop={8}
                      style={[
                        styles.retentionPill,
                        {
                          borderColor: selected ? aurora.acc1 : colors.glassBorder,
                          backgroundColor: selected ? aurora.acc1 + '1A' : colors.glass,
                        },
                      ]}
                    >
                      <Text style={{ color: selected ? aurora.acc1 : colors.textMuted, fontSize: sizes.sub, lineHeight: sizes.subLineHeight }}>
                        {opt}
                      </Text>
                    </PressableScale>
                  );
                })}
              </View>
              <Text
                style={[
                  styles.historyRetentionText,
                  { color: colors.textMuted, fontSize: sizes.sub, lineHeight: sizes.subLineHeight, paddingHorizontal: 20, marginBottom: 10 },
                ]}
              >
                Lowering retention deletes older runs across all tasks immediately.
              </Text>
              <ScrollView style={{ flex: 1, paddingHorizontal: 20 }}>
                {loadingHistory ? (
                  <ActivityIndicator color={aurora.acc1} style={{ marginVertical: 20 }} />
                ) : taskRunHistory.length === 0 ? (
                  <Text style={{ color: colors.textMuted, textAlign: 'center', marginVertical: 20 }}>
                    No execution logs found for this task.
                  </Text>
                ) : (
                  taskRunHistory.map((run) => (
                    <Card key={run.id} style={styles.runCard}>
                      <View style={styles.runCardHeader}>
                        <Text style={{ color: colors.text, fontSize: 13, fontWeight: 'bold' }}>
                          📅 {new Date(run.started_at).toLocaleString()}
                        </Text>
                        {(() => {
                          const badge = getOutcomeBadgeProps(run.status, darkTheme);
                          return (
                            <Text style={[styles.badge, { backgroundColor: badge.backgroundColor, color: badge.color }]}>
                              {badge.label}
                            </Text>
                          );
                        })()}
                      </View>
                      {run.completed_at ? (
                        <Text style={{ color: colors.textMuted, fontSize: 11, marginBottom: 8, fontVariant: ['tabular-nums'] }}>
                          {`Duration: ${formatDurationMs(Math.max(0, run.completed_at - run.started_at))}`}
                        </Text>
                      ) : null}
                      {run.output ? (
                        <View style={[
                          styles.outputContainer,
                          {
                            backgroundColor: run.status === 'failed' ? 'rgba(239, 68, 68, 0.12)' : 'rgba(0,0,0,0.3)',
                            borderColor: run.status === 'failed' ? 'rgba(239, 68, 68, 0.35)' : colors.glassBorder,
                          }
                        ]}>
                          <Text style={{
                            color: run.status === 'failed' ? '#f87171' : '#a5b4fc',
                            fontSize: 11,
                            fontWeight: 'bold',
                            marginBottom: 4,
                          }}>
                            {run.status === 'failed' ? 'FAILURE REASON' : 'OUTPUT LOG'}
                          </Text>
                          <Text style={{
                            color: run.status === 'failed' ? '#fca5a5' : '#e0e7ff',
                            fontSize: 12,
                            fontFamily: 'monospace',
                          }}>
                            {run.output}
                          </Text>
                        </View>
                      ) : null}
                    </Card>
                  ))
                )}
              </ScrollView>

              <View style={{ paddingHorizontal: 20, paddingVertical: 10 }}>
                <PrimaryButton label="Close Details" onPress={handleCloseDetail} />
              </View>
            </View>
          )}
        </LinearGradient>
      </Modal>
    </AuroraScreen>
  );
}