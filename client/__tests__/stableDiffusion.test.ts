import AsyncStorage from '@react-native-async-storage/async-storage';
import * as FileSystem from 'expo-file-system';
import {
  initializeSDModel,
  generateSDImage,
  isSdModelLoaded,
  sdInitError,
  resetSdState,
  SD_MODELS,
  SD_DEFAULT_MODEL_NAME,
  getSDModelSpec,
  isSDModelDownloaded,
  getSDModelPath,
  downloadSDModel,
  deleteSDModel,
  checkSDHardwareReadiness,
  cancelSDGeneration,
  isSDGenerationCancelled,
  isSDGenerating,
  executeGenerateImageTool,
} from '../utils/stableDiffusion';

let mockSDModule: any;

jest.mock('stable-diffusion', () => ({
  default: {
    initializeModel: jest.fn(),
    generateImage: jest.fn(),
  },
}));

jest.mock('react-native', () => {
  const actual = jest.requireActual('react-native');
  return actual;
});

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);

jest.mock('expo-file-system', () => ({
  documentDirectory: 'file:///mock-document-dir/',
  getInfoAsync: jest.fn().mockImplementation((path: string) => {
    return Promise.resolve({ exists: true, uri: path });
  }),
  makeDirectoryAsync: jest.fn().mockResolvedValue(true),
  writeAsStringAsync: jest.fn().mockResolvedValue(true),
  deleteAsync: jest.fn().mockResolvedValue(true),
  downloadAsync: jest.fn().mockImplementation((url: string, dest: string) =>
    Promise.resolve({ uri: dest, status: 200 })
  ),
  createDownloadResumable: jest.fn().mockImplementation((url: string, dest: string, opts: any, callback: any) => ({
    downloadAsync: jest.fn().mockImplementation(async () => {
      if (callback) {
        callback({ totalBytesWritten: 1000, totalBytesExpectedToWrite: 1000 });
      }
      return { uri: dest, status: 200 };
    }),
  })),
  EncodingType: { UTF8: 'utf8' },
}));

jest.mock('expo-file-system/legacy', () => require('expo-file-system'));

jest.mock('../utils/ramDetection', () => ({
  detectRamBytes: jest.fn().mockResolvedValue(8 * 1024 * 1024 * 1024),
}));

describe('stableDiffusion utility', () => {
  beforeEach(async () => {
    jest.clearAllMocks();
    await AsyncStorage.clear();
    resetSdState();
    mockSDModule = (require('stable-diffusion') as any).default;
    mockSDModule.initializeModel.mockResolvedValue(true);
    mockSDModule.generateImage.mockImplementation(
      (_p: string, _n: string, _s: number, _w: number, _h: number, _seed: number, out: string) => Promise.resolve(out)
    );
    await AsyncStorage.setItem('sd_model_downloaded_SD 1.5 LCM Q4_0_path', '/path/to/lcm.gguf');
  });

  it('exposes defined models with specs', () => {
    expect(SD_MODELS.length).toBeGreaterThanOrEqual(2);
    const defaultModel = getSDModelSpec(SD_DEFAULT_MODEL_NAME);
    expect(defaultModel).toBeDefined();
    expect(defaultModel?.name).toBe('SD 1.5 LCM Q4_0');
    expect(defaultModel?.downloadUrl).toContain('huggingface.co');
  });

  it('fails visibly when native initialization fails', async () => {
    mockSDModule.initializeModel.mockRejectedValue(new Error('Native initialization failed'));

    await expect(initializeSDModel()).rejects.toThrow('Native initialization failed');
    expect(isSdModelLoaded).toBe(false);
    expect(sdInitError).toContain('Native initialization failed');

    await expect(generateSDImage('a cozy cottage', '', 1)).rejects.toThrow('Native initialization failed');
    expect(FileSystem.writeAsStringAsync).not.toHaveBeenCalled();
  });

  it('fails visibly when no model path is configured', async () => {
    await AsyncStorage.removeItem('sd_model_downloaded_SD 1.5 LCM Q4_0_path');
    resetSdState();
    await expect(initializeSDModel()).rejects.toThrow('No downloaded model found');
    expect(isSdModelLoaded).toBe(false);
  });

  it('initializes native module if model path is set', async () => {
    await AsyncStorage.setItem('sd_model_downloaded_SD 1.5 LCM Q4_0_path', '/path/to/lcm.gguf');
    mockSDModule.initializeModel.mockResolvedValueOnce(true);

    await initializeSDModel();

    expect(mockSDModule.initializeModel).toHaveBeenCalledWith('/path/to/lcm.gguf');
  });

  it('checks if a model is downloaded based on flag and disk existence', async () => {
    // When no flag is set, returns false
    const notSet = await isSDModelDownloaded('SD 1.5 LCM Q4_0');
    expect(notSet).toBe(false);

    // When flag is set but file missing on disk, returns false
    await AsyncStorage.setItem('sd_model_downloaded_SD 1.5 LCM Q4_0', 'true');
    await AsyncStorage.setItem('sd_model_downloaded_SD 1.5 LCM Q4_0_path', 'file:///mock-document-dir/models/sd/sd1.5-lcm-q4_0.gguf');
    (FileSystem.getInfoAsync as jest.Mock).mockResolvedValueOnce({ exists: false });
    const fileMissing = await isSDModelDownloaded('SD 1.5 LCM Q4_0');
    expect(fileMissing).toBe(false);

    // When flag is set and file exists on disk, returns true
    (FileSystem.getInfoAsync as jest.Mock).mockResolvedValue({ exists: true });
    const downloaded = await isSDModelDownloaded('SD 1.5 LCM Q4_0');
    expect(downloaded).toBe(true);

    const path = await getSDModelPath('SD 1.5 LCM Q4_0');
    expect(path).toBe('file:///mock-document-dir/models/sd/sd1.5-lcm-q4_0.gguf');
  });

  it('downloads model and records storage keys', async () => {
    (FileSystem.getInfoAsync as jest.Mock).mockResolvedValue({ exists: false });

    let progressCalled = false;
    const dest = await downloadSDModel('SD 1.5 LCM Q4_0', (downloaded, total) => {
      progressCalled = true;
      expect(downloaded).toBe(total);
    });

    expect(dest).toContain('sd1.5-lcm-q4_0.gguf');
    expect(progressCalled).toBe(true);
    expect(await AsyncStorage.getItem('sd_model_downloaded_SD 1.5 LCM Q4_0')).toBe('true');
  });

  it('deletes model from disk and async storage', async () => {
    await AsyncStorage.setItem('sd_model_downloaded_SD 1.5 LCM Q4_0', 'true');
    await AsyncStorage.setItem('sd_model_downloaded_SD 1.5 LCM Q4_0_path', 'file:///mock-document-dir/models/sd/sd1.5-lcm-q4_0.gguf');
    (FileSystem.getInfoAsync as jest.Mock).mockResolvedValue({ exists: true });

    await deleteSDModel('SD 1.5 LCM Q4_0');

    expect(FileSystem.deleteAsync).toHaveBeenCalled();
    expect(await AsyncStorage.getItem('sd_model_downloaded_SD 1.5 LCM Q4_0')).toBeNull();
  });

  it('evaluates hardware readiness against the 6GB RAM floor', async () => {
    const readiness = await checkSDHardwareReadiness();
    expect(readiness.ramFloorPassed).toBe(true);
    expect(readiness.canRun).toBe(true);
  });

  it('handles cancellation gracefully during generation', async () => {
    cancelSDGeneration();
    await expect(generateSDImage('test prompt', '', 3)).rejects.toThrow('cancelled by the user');
  });

  it('executes generate_image tool wrapper successfully', async () => {
    const result = await executeGenerateImageTool({
      prompt: 'a futuristic cyberpunk city at dusk',
      steps: 1,
    });

    expect(result.success).toBe(true);
    expect(result.imageUri).toContain('img_');
    expect(result.prompt).toBe('a futuristic cyberpunk city at dusk');
    expect(result.steps).toBe(1);
    expect(result.width).toBe(512);
    expect(result.height).toBe(512);
  });

  it('fails tool execution if prompt is empty', async () => {
    const result = await executeGenerateImageTool({ prompt: '   ' });
    expect(result.success).toBe(false);
    expect(result.error).toContain('Prompt cannot be empty');
  });

  it('fails tool execution if prompt exceeds 1000 characters', async () => {
    const result = await executeGenerateImageTool({ prompt: 'a'.repeat(1005) });
    expect(result.success).toBe(false);
    expect(result.error).toContain('Prompt exceeds maximum length');
  });

  it('rejects deletion of unknown model', async () => {
    await expect(deleteSDModel('Nonexistent Model')).rejects.toThrow('Cannot delete unknown model');
  });

  it('shares in-flight promise for concurrent download requests', async () => {
    (FileSystem.getInfoAsync as jest.Mock).mockResolvedValue({ exists: false });

    const p1 = downloadSDModel('SD 1.5 LCM Q4_0');
    const p2 = downloadSDModel('SD 1.5 LCM Q4_0');

    expect(p1).toBe(p2);
    await Promise.all([p1, p2]);
  });

  it('clamps execution steps within safe boundaries (1 to 50)', async () => {
    (FileSystem.getInfoAsync as jest.Mock).mockResolvedValue({ exists: true });

    // High step count clamped to 50
    const resHigh = await executeGenerateImageTool({
      prompt: 'a tranquil lake',
      steps: 120,
    });
    expect(resHigh.success).toBe(true);
    expect(resHigh.steps).toBe(50);

    // Non-positive step count falls back to default 20
    const resLow = await executeGenerateImageTool({
      prompt: 'a tranquil lake',
      steps: -10,
    });
    expect(resLow.success).toBe(true);
    expect(resLow.steps).toBe(20);
  });

  it('resets cancellation state on subsequent generation calls', async () => {
    (FileSystem.getInfoAsync as jest.Mock).mockResolvedValue({ exists: true });

    // Cancel active state
    cancelSDGeneration();
    expect(isSDGenerationCancelled()).toBe(true);

    // Subsequent executeGenerateImageTool automatically resets cancellation and succeeds
    const res = await executeGenerateImageTool({
      prompt: 'a tranquil lake after cancellation',
    });
    expect(res.success).toBe(true);
    expect(isSDGenerationCancelled()).toBe(false);
  });

  it('prevents concurrent image generations via isSDGenerating mutex', async () => {
    (FileSystem.getInfoAsync as jest.Mock).mockResolvedValue({ exists: true });

    // Start first generation
    const gen1 = generateSDImage('first prompt', '', 5);
    expect(isSDGenerating()).toBe(true);

    // Concurrent second generation should throw
    await expect(generateSDImage('concurrent prompt')).rejects.toThrow(
      'already running'
    );

    await gen1;
    expect(isSDGenerating()).toBe(false);
  });

  it('automatically persists generated image to useImageGalleryStore on success', async () => {
    (FileSystem.getInfoAsync as jest.Mock).mockResolvedValue({ exists: true });
    const { useImageGalleryStore } = require('../store/useImageGalleryStore');
    const prevCount = useImageGalleryStore.getState().images.length;

    const res = await executeGenerateImageTool({
      prompt: 'a picturesque mountain sunrise',
      steps: 10,
      seed: 42,
    });

    expect(res.success).toBe(true);
    expect(res.imageUri).toBeDefined();
    const images = useImageGalleryStore.getState().images;
    expect(images.length).toBe(prevCount + 1);
    expect(images[0].prompt).toBe('a picturesque mountain sunrise');
    expect(images[0].seed).toBe(42);
  });

  it('surfaces native generation failures instead of returning a placeholder image', async () => {
    mockSDModule.generateImage.mockRejectedValueOnce(new Error('txt2img failed'));
    const result = await executeGenerateImageTool({ prompt: 'a stormy sea' });
    expect(result.success).toBe(false);
    expect(result.error).toContain('txt2img failed');
    expect(FileSystem.writeAsStringAsync).not.toHaveBeenCalled();
  });
});
