import DeviceAgentNative from '../modules/device-agent';
import { deriveShizukuState } from './shizuku';

export async function readHasShizuku(): Promise<boolean> {
  try {
    if (!DeviceAgentNative?.getShizukuStatus) {
      return false;
    }
    const status = await DeviceAgentNative.getShizukuStatus();
    return Boolean(status && deriveShizukuState(status) === 'ready');
  } catch {
    return false;
  }
}
