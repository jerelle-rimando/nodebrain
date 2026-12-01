import { useEffect, useState } from 'react';
import { MessageSquare, GitFork, LayoutTemplate, Shield, Plug, BarChart3, User, Cloud, Settings } from 'lucide-react';
import { Dashboard } from './components/dashboard/Dashboard';
import { NodeGraph } from './components/graph/NodeGraph';
import { CredentialVault } from './components/vault/CredentialVault';
import { useStore } from './stores/appStore';
import { useLiveSync } from './hooks/useLiveSync';
import { api } from './utils/api';
import { IntegrationsPage } from './components/integrations/IntegrationsPage';
import { AnalyticsPage } from './components/analytics/AnalyticsPage';
import { ServersPage } from './components/servers/ServersPage';
import { SettingsPage } from './components/settings/SettingsPage';
import { TemplatesPage } from './components/templates/TemplatesPage';
import { ToastContainer } from './components/shared/Toast';
import { ApprovalModal } from './components/shared/ApprovalModal';
import { RecordingReview } from './components/recorder/RecordingReview';
import { TakeControlModal } from './components/shared/TakeControlModal';
import { toast } from './components/shared/Toast';
import TitleBar from './components/shared/TitleBar';
import { ConnectionBanner } from './components/shared/ConnectionBanner';
import { OnboardingScreen } from './components/onboarding/OnboardingScreen';
import { loadAiMode } from './utils/aiSetup';

// Nav order follows the arc of a user's journey through the app:
//   work surfaces first  — Dashboard (workflows + site chat, the home screen),
//                           NodeGraph (LLM agents, their logs and chats)
//   discovery/setup next  — Templates (one-click starting points) and
//                           Integrations (capabilities) a new user needs early
//   set-once config       — Vault (configure credentials once, rarely revisit)
//   retrospective         — Analytics (look back at what ran)
//   future setup          — Servers (rendered separately, below)
// Only the order is intentional here; icons, tooltips, and active-state styling
// are unchanged.
const NAV_ITEMS = [
  { id: 'dashboard' as const, label: 'Dashboard', icon: MessageSquare },
  { id: 'graph' as const, label: 'NodeGraph', icon: GitFork },
  { id: 'templates' as const, label: 'Templates', icon: LayoutTemplate },
  { id: 'integrations' as const, label: 'Integrations', icon: Plug },
  { id: 'vault' as const, label: 'Vault', icon: Shield },
  { id: 'analytics' as const, label: 'Analytics', icon: BarChart3 },
];

export default function App() {
  const { activeTab, setActiveTab, agents, setAgents, setCredentials, setTasks, setLogs, setAvailableModels } = useStore();
  const [onboardingComplete, setOnboardingComplete] = useState<boolean | null>(null);
  const [showServers, setShowServers] = useState(false);
  const [agentsLoaded, setAgentsLoaded] = useState(false);
  // Read from the app itself (root package.json via app.getVersion()) so the
  // header can't drift from the release. Null while the call is in flight and
  // in a plain browser with no Electron bridge: the header shows nothing then.
  const [appVersion, setAppVersion] = useState<string | null>(null);
  useLiveSync();

  useEffect(() => {
    const electronAPI = (window as any).electronAPI;
    if (!electronAPI?.getAppVersion) return;
    electronAPI.getAppVersion()
      .then((v: unknown) => { if (typeof v === 'string' && v) setAppVersion(v); })
      .catch(() => {});
  }, []);

  useEffect(() => {
    const electronAPI = (window as any).electronAPI;
    if (electronAPI) {
      // The AI choice is read first so the Dashboard opens the right way
      // round (chat folded or open) instead of switching after a moment.
      Promise.all([electronAPI.isOnboardingComplete(), loadAiMode()]).then(([complete]: [boolean, void]) => {
        setOnboardingComplete(complete);
      }).catch(() => setOnboardingComplete(true));
    } else {
      setOnboardingComplete(true);
    }
  }, []);

  useEffect(() => {
    Promise.all([
      api.getAgents(),
      api.getCredentials(),
      api.getTasks(),
      api.getLogs(),
      api.getModels(),
    ])
      .then(([agents, credentials, tasks, logs, models]) => {
        setAgents(agents);
        setCredentials(credentials);
        setTasks(tasks);
        setLogs(logs);
        setAvailableModels(models);
      })
      .catch(console.error)
      .finally(() => setAgentsLoaded(true));

    // A recording finished while this window wasn't listening (reload,
    // reconnect) is still waiting for review on the backend.
    api.getRecordings()
      .then((recs) => {
        const waiting = recs.find((r) => r.state === 'review');
        if (waiting) useStore.getState().setRecordingReview(waiting);
      })
      .catch(() => {});

    // A pause that began while this window wasn't listening still needs an answer.
    api.getTakeControls()
      .then((reqs) => { for (const r of reqs) useStore.getState().addPendingTakeControl(r); })
      .catch(() => {});

  }, [setAgents, setCredentials, setTasks, setLogs, setActiveTab]);

  if (onboardingComplete === null || !agentsLoaded) return null;

  if (!onboardingComplete && agents.length === 0) {
    return <OnboardingScreen onComplete={() => setOnboardingComplete(true)} />;
  }

  return (
    <div className="flex flex-col h-screen bg-brain-bg overflow-hidden">
      <ConnectionBanner />
      <TitleBar />
      <div className="flex flex-1 overflow-hidden">
      {/* Sidebar */}
      <aside className="w-14 flex flex-col items-center py-4 gap-2 border-r border-brain-border bg-brain-surface flex-shrink-0">
        {/* Logo */}
        <div className="w-8 h-8 rounded-lg bg-brain-accent flex items-center justify-center mb-3">
          <User size={16} className="text-white" />
        </div>

        {NAV_ITEMS.map(({ id, label, icon: Icon }) => (
          <button
            key={id}
            onClick={() => { setShowServers(false); setActiveTab(id); }}
            title={label}
            className={`w-10 h-10 rounded-xl flex items-center justify-center transition-all ${
              !showServers && activeTab === id
                ? 'bg-brain-accent/20 border border-brain-accent/30 text-brain-accent'
                : 'text-brain-text-dim hover:text-brain-text hover:bg-brain-border'
            }`}
          >
            <Icon size={18} />
          </button>
        ))}

        <button
          onClick={() => setShowServers(true)}
          title="Servers"
          className={`w-10 h-10 rounded-xl flex items-center justify-center transition-all ${
            showServers
              ? 'bg-brain-accent/20 border border-brain-accent/30 text-brain-accent'
              : 'text-brain-text-dim hover:text-brain-text hover:bg-brain-border'
          }`}
        >
          <Cloud size={18} />
        </button>

        <button
          onClick={() => { setShowServers(false); setActiveTab('settings'); }}
          title="Settings"
          className={`w-10 h-10 rounded-xl flex items-center justify-center transition-all ${
            !showServers && activeTab === 'settings'
              ? 'bg-brain-accent/20 border border-brain-accent/30 text-brain-accent'
              : 'text-brain-text-dim hover:text-brain-text hover:bg-brain-border'
          }`}
        >
          <Settings size={18} />
        </button>

        <div className="mt-auto">
          <StatusDot />
        </div>
      </aside>

      {/* Main Content */}
      <div className="flex flex-col flex-1 overflow-hidden">
        {/* Top bar */}
        <header className="h-10 flex items-center px-4 border-b border-brain-border bg-brain-surface flex-shrink-0">
          <span className="text-xs font-semibold text-brain-text-dim uppercase tracking-wider">
            {showServers ? 'Servers' : activeTab === 'settings' ? 'Settings' : NAV_ITEMS.find((n) => n.id === activeTab)?.label}
          </span>
          <div className="ml-auto text-xs text-brain-text-dim font-mono">
            {appVersion ? `v${appVersion}` : null}
          </div>
        </header>

        {/* Content */}
        <div className="flex flex-1 overflow-hidden">
          <main className="flex-1 overflow-hidden">
            {showServers && <ServersPage />}
            {!showServers && activeTab === 'dashboard' && <Dashboard />}
            {!showServers && activeTab === 'graph' && <NodeGraph />}
            {!showServers && activeTab === 'templates' && <TemplatesPage />}
            {!showServers && activeTab === 'vault' && <CredentialVault />}
            {!showServers && activeTab === 'integrations' && <IntegrationsPage />}
            {!showServers && activeTab === 'analytics' && <AnalyticsPage />}
            {!showServers && activeTab === 'settings' && <SettingsPage />}
          </main>
        </div>
      </div>
      </div>
      <ApprovalModal />
      <RecordingReview />
      <TakeControlModal />
      <ToastContainer />
    </div>
  );
}

function StatusDot() {
  return (
    <div title="Backend connected" className="w-2 h-2 rounded-full bg-brain-success animate-pulse-slow" />
  );
}
