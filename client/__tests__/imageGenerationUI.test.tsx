import React from 'react';
import renderer, { act } from 'react-test-renderer';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Sharing from 'expo-sharing';
import * as Clipboard from 'expo-clipboard';
import { ImageGenerationCard } from '../components/chat/ImageGenerationCard';

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);

jest.mock('expo-sharing', () => ({
  isAvailableAsync: jest.fn().mockResolvedValue(true),
  shareAsync: jest.fn().mockResolvedValue(true),
}));

jest.mock('expo-clipboard', () => ({
  setStringAsync: jest.fn().mockResolvedValue(true),
}));

jest.mock('expo-router', () => ({
  useRouter: () => ({
    push: jest.fn(),
    replace: jest.fn(),
    navigate: jest.fn(),
  }),
  router: {
    push: jest.fn(),
    replace: jest.fn(),
    navigate: jest.fn(),
  },
}));

jest.mock('../db/client', () => ({
  db: null,
  expoDb: null,
  initializeDatabase: jest.fn(async () => {}),
  default: null,
}));

jest.mock('../hooks/useAurora', () => ({
  useAurora: () => ({
    colors: {
      text: '#ffffff',
      textMuted: '#94a3b8',
      skyBottom: '#0f172a',
      glassBorder: 'rgba(255,255,255,0.1)',
      bubbleAssistant: '#1e293b',
      bubbleAssistantBorder: '#334155',
    },
    sizes: {
      title: 18,
      sub: 14,
    },
    aurora: {
      acc1: '#818cf8',
      acc2: '#c084fc',
    },
  }),
}));

describe('ImageGenerationCard', () => {
  let activeTree: any = null;

  beforeEach(() => {
    jest.clearAllMocks();
  });

  afterEach(() => {
    if (activeTree) {
      act(() => {
        activeTree.unmount();
      });
      activeTree = null;
    }
  });

  it('renders generating progress and cancel button', () => {
    const onCancelMock = jest.fn();
    act(() => {
      activeTree = renderer.create(
        <ImageGenerationCard
          prompt="a majestic mountain at sunrise"
          status="generating"
          currentStep={10}
          totalSteps={20}
          onCancel={onCancelMock}
        />
      );
    });

    const root = activeTree.root;
    const stepText = root.find((n: any) =>
      n.type === 'Text' && typeof n.props.children === 'string' && n.props.children.includes('Step 10 of 20')
    );
    expect(stepText).toBeDefined();

    const cancelBtn = root.find((n: any) => n.props.accessibilityLabel === 'Cancel image generation');
    expect(cancelBtn).toBeDefined();
    act(() => {
      cancelBtn.props.onPress();
    });
    expect(onCancelMock).toHaveBeenCalled();
  });

  it('renders completed image preview with action buttons', async () => {
    act(() => {
      activeTree = renderer.create(
        <ImageGenerationCard
          prompt="a neon futuristic motorcycle"
          status="completed"
          currentStep={20}
          totalSteps={20}
          imageUri="file:///mock/img_123.png"
          seed={42}
          durationMs={12000}
        />
      );
    });

    const root = activeTree.root;
    const shareBtn = root.find((n: any) => n.props.accessibilityLabel === 'Share image');
    const saveBtn = root.find((n: any) => n.props.accessibilityLabel === 'Save image');
    const copyBtn = root.find((n: any) => n.props.accessibilityLabel === 'Copy prompt');

    expect(shareBtn).toBeDefined();
    expect(saveBtn).toBeDefined();
    expect(copyBtn).toBeDefined();

    await act(async () => {
      await shareBtn.props.onPress();
    });
    expect(Sharing.shareAsync).toHaveBeenCalledWith('file:///mock/img_123.png', expect.anything());

    await act(async () => {
      await saveBtn.props.onPress();
    });
    expect(Sharing.shareAsync).toHaveBeenCalledWith('file:///mock/img_123.png', expect.objectContaining({ dialogTitle: 'Save Image' }));

    await act(async () => {
      await copyBtn.props.onPress();
    });
    expect(Clipboard.setStringAsync).toHaveBeenCalledWith('a neon futuristic motorcycle');
  });

  it('handles Sharing and Clipboard failures gracefully', async () => {
    (Clipboard.setStringAsync as jest.Mock).mockRejectedValueOnce(new Error('Clipboard permission denied'));
    (Sharing.shareAsync as jest.Mock).mockRejectedValueOnce(new Error('Sharing cancelled'));

    act(() => {
      activeTree = renderer.create(
        <ImageGenerationCard
          prompt="a mountain landscape"
          status="completed"
          currentStep={20}
          totalSteps={20}
          imageUri="file:///mock/img_error.png"
        />
      );
    });

    const root = activeTree.root;
    const copyBtn = root.find((n: any) => n.props.accessibilityLabel === 'Copy prompt');
    const shareBtn = root.find((n: any) => n.props.accessibilityLabel === 'Share image');

    await act(async () => {
      await copyBtn.props.onPress();
    });

    let errorText = root.find((n: any) =>
      n.type === 'Text' && typeof n.props.children === 'string' && n.props.children.includes('Failed to copy prompt')
    );
    expect(errorText).toBeDefined();

    await act(async () => {
      await shareBtn.props.onPress();
    });

    errorText = root.find((n: any) =>
      n.type === 'Text' && typeof n.props.children === 'string' && n.props.children.includes('Failed to share image')
    );
    expect(errorText).toBeDefined();
  });

  it('renders cancelled or error states with message', () => {
    act(() => {
      activeTree = renderer.create(
        <ImageGenerationCard
          prompt="landscape"
          status="error"
          errorMessage="Native context crashed"
        />
      );
    });

    const root = activeTree.root;
    const errorText = root.find((n: any) =>
      n.type === 'Text' && typeof n.props.children === 'string' && n.props.children.includes('Native context crashed')
    );
    expect(errorText).toBeDefined();
  });
});
