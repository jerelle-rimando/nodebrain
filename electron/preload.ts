import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('electronAPI', {
  isFirstRun: () => ipcRenderer.invoke('is-first-run'),
  completeSetup: () => ipcRenderer.invoke('complete-setup'),
  selectFolder: () => ipcRenderer.invoke('select-folder'),
  // Returns { token, name }, { canceled: true } or { error }. Never a path.
  pickUploadFile: (accept?: string) => ipcRenderer.invoke('pick-upload-file', accept),
  // A spreadsheet batch's sheet and folder: { token, name }, { canceled } or { error }. Never a path.
  pickBatchSheet: () => ipcRenderer.invoke('pick-batch-sheet'),
  pickBatchFolder: () => ipcRenderer.invoke('pick-batch-folder'),
  getAppVersion: () => ipcRenderer.invoke('get-app-version'),
  logRendererError: (payload: { kind: string; message: string; stack?: string; source?: string }) =>
    ipcRenderer.invoke('log-renderer-error', payload),
  testApiKey: (provider: string, key: string) => ipcRenderer.invoke('test-api-key', provider, key),
  saveCredential: (payload: { name: string; provider: string; value: string; description?: string; baseUrl?: string }) =>
    ipcRenderer.invoke('save-credential', payload),
  loadMainApp: () => ipcRenderer.invoke('load-main-app'),
  openExternal: (url: string) => ipcRenderer.invoke('open-external', url),
  resetAllData: () => ipcRenderer.invoke('reset-all-data'),
  getLaunchOnStartup: () => ipcRenderer.invoke('get-launch-on-startup'),
  setLaunchOnStartup: (enabled: boolean) => ipcRenderer.invoke('set-launch-on-startup', enabled),
  windowMinimize: () => ipcRenderer.invoke('window-minimize'),
  windowMaximize: () => ipcRenderer.invoke('window-maximize'),
  windowClose: () => ipcRenderer.invoke('window-close'),
  bringToFront: () => ipcRenderer.invoke('window-bring-to-front'),
  isOnboardingComplete: () => ipcRenderer.invoke('is_onboarding_complete'),
  completeOnboarding: () => ipcRenderer.invoke('complete_onboarding'),
  getAiMode: () => ipcRenderer.invoke('get-ai-mode'),
  setAiMode: (mode: 'assistant' | 'none') => ipcRenderer.invoke('set-ai-mode', mode),
  getBackendUrl: () => ipcRenderer.invoke('get-backend-url'),
  setBackendUrl: (url: string) => ipcRenderer.invoke('set-backend-url', url),
  startLocalSetup: () => ipcRenderer.invoke('start-local-setup'),
  checkExistingOllama: () => ipcRenderer.invoke('check-existing-ollama'),
  onLocalSetupEvent: (callback: (payload: { fn: string; args: unknown[] }) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, payload: { fn: string; args: unknown[] }) => callback(payload);
    ipcRenderer.on('local-setup-event', listener);
    return () => ipcRenderer.removeListener('local-setup-event', listener);
  },
  // Opt-in only — dropped in the main process unless consent is 'granted'.
  // Safe to call unconditionally; failures are swallowed on the other end.
  telemetry: (eventName: string, properties?: Record<string, unknown>) =>
    ipcRenderer.invoke('telemetry:event', eventName, properties || {}),
  getTelemetryConsent: () => ipcRenderer.invoke('telemetry:get-consent'),
  // Returns { consent, saved }: what is saved now, and whether that's what was asked for.
  setTelemetryConsent: (consent: 'granted' | 'denied') => ipcRenderer.invoke('telemetry:set-consent', consent),
});