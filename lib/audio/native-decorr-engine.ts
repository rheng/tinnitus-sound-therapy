import { requireOptionalNativeModule } from 'expo-modules-core';

import { TherapySettings } from '@/lib/audio/web-decorr-engine';

type NativeDspModule = {
  start(settings: TherapySettings): Promise<void> | void;
  setSettings(settings: TherapySettings): Promise<void> | void;
  stop(): Promise<void> | void;
  isRunning(): Promise<boolean> | boolean;
  debugState(): Promise<Record<string, unknown>> | Record<string, unknown>;
};

const nativeModule = requireOptionalNativeModule<NativeDspModule>('TinnitusDsp');

export class NativeDecorrEngine {
  get available() {
    return !!nativeModule;
  }

  async start(settings: TherapySettings) {
    if (!nativeModule) {
      throw new Error('Native DSP module not available in this runtime.');
    }
    await nativeModule.start(settings);
  }

  async setSettings(settings: TherapySettings) {
    if (!nativeModule) {
      return;
    }
    await nativeModule.setSettings(settings);
  }

  async stop() {
    if (!nativeModule) {
      return;
    }
    await nativeModule.stop();
  }

  async debugState() {
    if (!nativeModule) {
      return null;
    }
    return await nativeModule.debugState();
  }
}

export const nativeDecorrEngine = new NativeDecorrEngine();
