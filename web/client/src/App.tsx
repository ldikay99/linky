import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Attachment, OnboardingStepId, PermissionMode, SessionInfo } from "../../shared/protocol";
import { canManagePeople, isAdmin } from "../../shared/roles";
import { ApiError, LOGIN_EVENT, api, setCsrf } from "./api";
import { AiPanel } from "./features/admin/AiPanel";
import { PeoplePanel } from "./features/admin/PeoplePanel";
import { FirstPasswordScreen, LoginScreen } from "./features/auth/AuthScreens";
import { PasswordDialog } from "./features/auth/PasswordDialog";
import { MSG } from "../../shared/messages";
import { clearFileCache } from "./fileCache";
import { takeGoogleReturn } from "./googleReturn";
import { ChatView } from "./features/chat/ChatView";
import { MemoryPanel } from "./features/memory/MemoryPanel";
import { AzurePanel } from "./features/azure/AzurePanel";
import { HoursPanel } from "./features/reports/HoursPanel";
import { ReminderBanner, ReminderPanel, useReminders } from "./features/reminders/Reminders";
import { ConnectorsPanel, useConnectors } from "./features/connectors/Connectors";
import { Onboarding } from "./features/onboarding/Onboarding";
import { Sidebar } from "./features/sidebar/Sidebar";
import { FileViewer } from "./features/viewer/FileViewer";
import { SessionContext } from "./state/session";
import { useChat } from "./state/useChat";
import { Isotype, Mascot } from "./ui/brand";
import { Spinner, useToast } from "./ui/primitives";

const COLLAPSE_KEY = "linky.sidebar.collapsed";

function readCollapsed() {
  try {
    return localStorage.getItem(COLLAPSE_KEY) === "1";
  } catch {
    return false;
  }
}

function Locked({ message }: { message: string }) {
  return (
    <div className="locked">
      <Mascot size={96} />
      <h1>No se pudo abrir Linky</h1>
      <p>{message}</p>
      <button type="button" className="btn btn--primary btn--md" onClick={() => window.location.reload()}>
        <span>Reintentar</span>
      </button>
    </div>
  );
}

function Workspace({ session, onSession }: { session: SessionInfo; onSession: (s: SessionInfo) => void }) {
  const toast = useToast();
  const onError = useCallback((m: string) => toast("error", m), [toast]);
  const chat = useChat(onError);
  const connectors = useConnectors();
  const reminders = useReminders();
  const [collapsed, setCollapsed] = useState(readCollapsed);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [panel, setPanel] = useState(false);
  const [memoryOpen, setMemoryOpen] = useState(false);
  const [hoursOpen, setHoursOpen] = useState(false);
  const [remindersOpen, setRemindersOpen] = useState(false);
  const [peopleOpen, setPeopleOpen] = useState(false);
  const [aiOpen, setAiOpen] = useState(false);
  const [azureOpen, setAzureOpen] = useState(false);
  const [requestsCount, setRequestsCount] = useState(0);
  const [passwordOpen, setPasswordOpen] = useState(false);
  const [onboarding, setOnboarding] = useState(!session.onboarded);
  const [onboardingAt, setOnboardingAt] = useState<OnboardingStepId | undefined>(undefined);
  const [viewer, setViewer] = useState<{ items: Attachment[]; index: number } | null>(null);
  const isMobile = useRef(window.matchMedia("(max-width: 860px)"));

  const { conversations, activeId, unseen, open, rename, remove, clearAll } = chat;
  const loadConnectors = connectors.load;
  const onboarded = session.onboarded;
  useEffect(() => {
    const back = takeGoogleReturn();
    if (!back) return void loadConnectors();
    if ("denied" in back) {
      toast("error", MSG.googleDenied);
      return void loadConnectors();
    }
    // Vuelve de Google: se termina de conectar antes de leer el estado, para mostrarlo ya conectado.
    void api
      .googleFinish(back.code, back.state)
      .then((r) => toast("ok", `Google conectado como ${r.account}.`), (e) => toast("error", (e as Error).message))
      .finally(() => {
        void loadConnectors();
        if (onboarded) setPanel(true);
      });
  }, [loadConnectors, toast, onboarded]);

  useEffect(() => {
    try {
      localStorage.setItem(COLLAPSE_KEY, collapsed ? "1" : "0");
    } catch {
      /* sin almacenamiento: no pasa nada */
    }
  }, [collapsed]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        void open(null);
      }
      if ((e.ctrlKey || e.metaKey) && e.key === "b") {
        e.preventDefault();
        setCollapsed((c) => !c);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  const toggleSidebar = useCallback(() => (isMobile.current.matches ? setMobileOpen((o) => !o) : setCollapsed((c) => !c)), []);
  const closeMobile = useCallback(() => setMobileOpen(false), []);
  const onOpenFile = useCallback((a: Attachment, all: Attachment[]) => setViewer({ items: all, index: Math.max(0, all.findIndex((x) => x.id === a.id)) }), []);
  const onAction = useCallback((a: "open-connectors" | "open-onboarding") => {
    if (a === "open-connectors") return setPanel(true);
    setOnboardingAt(undefined);
    setOnboarding(true);
  }, []);

  const onMode = async (mode: PermissionMode) => {
    try {
      await api.setPermissionMode(mode);
      onSession({ ...session, user: { ...session.user, permissionMode: mode } });
    } catch (e) {
      onError((e as Error).message);
    }
  };

  const connectorsState = connectors.aggregate;
  const remindersCount = reminders.count;
  // El chat abierto cuenta como trabajando desde que se envía, antes de que el servidor lo confirme.
  const working = useMemo(() => (chat.busy && activeId ? new Set([...chat.working, activeId]) : chat.working), [chat.busy, chat.working, activeId]);
  // La barra no se vuelve a dibujar con cada tanda de texto del chat.
  const sidebar = useMemo(
    () => (
      <Sidebar
        session={session}
        collapsed={collapsed}
        mobileOpen={mobileOpen}
        conversations={conversations}
        activeId={activeId}
        working={working}
        unseen={unseen}
        connectorsState={connectorsState}
        onToggle={toggleSidebar}
        onNew={() => {
          void open(null);
          closeMobile();
        }}
        onOpen={(id) => {
          void open(id);
          closeMobile();
        }}
        onRename={(id, t) => void rename(id, t)}
        onDelete={(id) => void remove(id)}
        onConnectors={() => {
          setPanel(true);
          closeMobile();
        }}
        onReminders={() => {
          setRemindersOpen(true);
          closeMobile();
        }}
        remindersCount={remindersCount}
        onMemory={() => {
          setMemoryOpen(true);
          closeMobile();
        }}
        requestsCount={requestsCount}
        onAzure={() => {
          setAzureOpen(true);
          closeMobile();
        }}
        onHours={() => {
          setHoursOpen(true);
          closeMobile();
        }}
        onOnboarding={() => {
          setOnboardingAt(undefined);
          setOnboarding(true);
          closeMobile();
        }}
        onDataStatus={api.deleteDataStatus}
        onDeleteData={async () => {
          try {
            const r = await api.deleteMyData();
            clearFileCache();
            await clearAll();
            toast("ok", `Se borraron ${r.conversations} conversación(es), ${r.memories} recuerdo(s) y fragmento(s) de memoria y ${r.files} adjunto(s)${r.space === "space" ? ", y tu espacio de Linky en este servidor" : ""}.`);
            // Con el espacio borrado, las conexiones cambiaron: se revisan de nuevo.
            if (r.space === "space") void loadConnectors();
          } catch (e) {
            toast("error", (e as Error).message);
          }
        }}
        onPeople={() => {
          setPeopleOpen(true);
          closeMobile();
        }}
        onAi={() => {
          setAiOpen(true);
          closeMobile();
        }}
        onPassword={() => {
          setPasswordOpen(true);
          closeMobile();
        }}
        onLogout={async () => {
          await api.logout().catch(() => undefined);
          window.location.replace("/");
        }}
        onLogoutAll={async () => {
          await api.logoutAll().catch(() => undefined);
          window.location.replace("/");
        }}
        onCloseMobile={closeMobile}
      />
    ),
    [session, collapsed, mobileOpen, conversations, activeId, working, unseen, connectorsState, remindersCount, requestsCount, toggleSidebar, closeMobile, open, rename, remove, clearAll, toast, loadConnectors],
  );

  const finishOnboarding = async () => {
    setOnboarding(false);
    if (!session.onboarded) {
      await api.completeOnboarding().catch(() => undefined);
      onSession({ ...session, onboarded: true });
    }
  };

  if (onboarding) {
    // "Terminar después" también cuenta como visto: la configuración sigue disponible en la barra lateral.
    return <Onboarding session={session} startAt={onboardingAt} connectors={connectors} onClose={() => void finishOnboarding()} onFinish={() => void finishOnboarding()} />;
  }

  return (
    <div className={`app ${collapsed ? "is-collapsed" : ""}`}>
      {sidebar}
      <ChatView
        chat={chat}
        onMode={(m) => void onMode(m)}
        banner={<ReminderBanner state={reminders} onRegister={(prompt) => void chat.ask(prompt)} onOpenSettings={() => setRemindersOpen(true)} />}
        session={session}
        sidebarCollapsed={collapsed}
        onToggleSidebar={toggleSidebar}
        onOpenFile={onOpenFile}
        onAction={onAction}
      />
      <ReminderPanel open={remindersOpen} onClose={() => setRemindersOpen(false)} state={reminders} onRegister={(prompt) => void chat.ask(prompt)} />
      <MemoryPanel open={memoryOpen} onClose={() => setMemoryOpen(false)} />
      <AzurePanel open={azureOpen} onClose={() => setAzureOpen(false)} session={session} onAsk={(t) => void chat.ask(t)} onPending={setRequestsCount} />
      <HoursPanel open={hoursOpen} onClose={() => setHoursOpen(false)} session={session} />
      {canManagePeople(session.user, session.tenancy) && <PeoplePanel open={peopleOpen} onClose={() => setPeopleOpen(false)} session={session} />}
      {isAdmin(session.user) && <AiPanel open={aiOpen} onClose={() => setAiOpen(false)} />}
      {session.tenancy === "multi" && <PasswordDialog open={passwordOpen} onClose={() => setPasswordOpen(false)} />}
      <ConnectorsPanel open={panel} onClose={() => setPanel(false)} state={connectors} onProfile={(at) => { setOnboardingAt(at); setOnboarding(true); }} />
      <FileViewer items={viewer?.items ?? []} index={viewer?.index ?? 0} onClose={() => setViewer(null)} onIndex={(i) => setViewer((v) => (v ? { ...v, index: i } : v))} />
      {!session.ai.configured && <span className="sr-only">Modo de acciones directas: el asistente de IA no está configurado.</span>}
    </div>
  );
}

export function App() {
  const [session, setSession] = useState<SessionInfo | null>(null);
  const [locked, setLocked] = useState<string | null>(null);
  const [needLogin, setNeedLogin] = useState(false);

  const load = useCallback(async () => {
    try {
      const s = await api.session();
      setCsrf(s.csrf);
      setNeedLogin(false);
      setSession(s);
    } catch (e) {
      if (e instanceof ApiError && e.code === "login") return setNeedLogin(true);
      setLocked(e instanceof ApiError && e.status === 0 ? "No hay conexión con el servidor de Linky." : (e as Error).message);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // Modo multi: si la sesión vence o se cierra en otro equipo, vuelve a la pantalla de inicio de sesión.
  useEffect(() => {
    const onLogin = () => {
      setSession(null);
      setNeedLogin(true);
    };
    window.addEventListener(LOGIN_EVENT, onLogin);
    return () => window.removeEventListener(LOGIN_EVENT, onLogin);
  }, []);

  const entered = () => {
    clearFileCache();
    void load();
  };

  const leave = async () => {
    await api.logout().catch(() => undefined);
    setSession(null);
    setNeedLogin(true);
  };

  if (needLogin) return <LoginScreen onDone={entered} />;
  if (locked) return <Locked message={locked} />;
  if (!session) {
    return (
      <div className="boot">
        <Isotype size={56} animated />
        <Spinner size={18} />
      </div>
    );
  }
  if (session.user.mustChangePassword) return <FirstPasswordScreen onDone={entered} onLogout={() => void leave()} />;
  return (
    <SessionContext.Provider value={session}>
      <Workspace session={session} onSession={setSession} />
    </SessionContext.Provider>
  );
}
