import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Attachment, NoticePart, OnboardingStepId, PermissionMode, SessionInfo } from "../../shared/protocol";
import type { AutomationDraft, Notice, NoticeLink } from "../../shared/work";
import { canManagePeople, isAdmin, roleCan } from "../../shared/roles";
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
import { ReviewPanel } from "./features/reports/ReviewPanel";
import { ReminderBanner, useReminders } from "./features/reminders/Reminders";
import { AutomationsPage } from "./features/automations/AutomationsPage";
import { useAutomations } from "./features/automations/useAutomations";
import { MessagesPanel, type MessageStart } from "./features/messages/MessagesPanel";
import { usePeople } from "./features/messages/usePeople";
import { NoticeToasts, NoticesPanel } from "./features/notices/Notices";
import { UsoPanel } from "./features/uso/UsoPanel";
import { useNotices } from "./features/notices/useNotices";
import { ConnectorsPanel, useConnectors } from "./features/connectors/Connectors";
import { Onboarding } from "./features/onboarding/Onboarding";
import { Sidebar } from "./features/sidebar/Sidebar";
import { FileViewer } from "./features/viewer/FileViewer";
import { SessionContext } from "./state/session";
import { chatPath, useChat } from "./state/useChat";
import { AUTO, navigate, useRoute } from "./state/route";
import { GooglePageContext, useGooglePage } from "./state/googlePage";
import { useLiveConnection } from "./state/useLive";
import { Isotype, Mascot } from "./ui/brand";
import { Spinner, useToast, useToaster } from "./ui/primitives";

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

/** Un panel a la vez: abrir otro cierra el que estaba. Cada uno puede abrirse con algo ya puesto. Las automatizaciones no son un panel: tienen sus páginas. */
type Panel = { id: "connectors" | "memory" | "hours" | "review" | "notices" | "admin" | "ai" | "azure" | "password" | "uso" } | { id: "messages"; start: MessageStart | null };

function Workspace({ session, onSession }: { session: SessionInfo; onSession: (s: SessionInfo) => void }) {
  const toast = useToast();
  const onError = useCallback((m: string) => toast("error", m), [toast]);
  const chat = useChat(onError);
  const connectors = useConnectors();
  const reminders = useReminders();
  const refreshConnectors = connectors.refresh;
  const googlePage = useGooglePage({
    on: session.googleBridge && !session.googleSignIn,
    userId: session.user.id,
    api,
    onConnected: (account) => {
      toast("ok", `Google conectado como ${account}.`);
      void refreshConnectors(["google"]);
    },
    onFailed: (m) => toast("error", m),
    onChange: () => void refreshConnectors(["google"], false),
  });
  const multi = session.tenancy === "multi";
  useLiveConnection();
  const people = usePeople(multi);
  const automations = useAutomations();
  const [collapsed, setCollapsed] = useState(readCollapsed);
  const route = useRoute();
  const onAutomations = route.page !== "chat";
  /** En el editor, la barra lateral se contrae para dar todo el ancho al lienzo (se puede abrir); al salir vuelve como estaba. */
  const inEditor = route.page === "editor" || route.page === "plantilla";
  const [editorCollapsed, setEditorCollapsed] = useState(true);
  useEffect(() => {
    if (inEditor) setEditorCollapsed(true);
  }, [inEditor]);
  const sidebarCollapsed = inEditor ? editorCollapsed : collapsed;
  /** Un borrador que va al editor de una nueva (desde Azure o Mensajes). */
  const [autoDraft, setAutoDraft] = useState<{ draft: Partial<AutomationDraft>; n: number } | null>(null);
  const newAutomation = useCallback((draft: Partial<AutomationDraft>) => {
    setPanel(null);
    setAutoDraft((x) => ({ draft, n: (x?.n ?? 0) + 1 }));
    navigate({ page: "editor", id: null, tab: "editor" });
  }, []);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [panel, setPanel] = useState<Panel | null>(null);
  const closePanel = useCallback(() => setPanel(null), []);
  const showing = (id: Panel["id"]) => panel?.id === id;
  /** Con quién tiene abierto el chat: de eso no se le avisa. */
  const talking = useRef<string | null>(null);
  const onPerson = useCallback((id: string | null) => void (talking.current = id), []);
  const [onboarding, setOnboarding] = useState(!session.onboarded);
  const [onboardingAt, setOnboardingAt] = useState<OnboardingStepId | undefined>(undefined);
  const [viewer, setViewer] = useState<{ items: Attachment[]; index: number } | null>(null);
  const isMobile = useRef(window.matchMedia("(max-width: 53.75em)"));

  const { conversations, activeId, unseen, open, rename, remove, clearAll } = chat;
  const loadConnectors = connectors.load;
  const onboarded = session.onboarded;
  useEffect(() => {
    const back = takeGoogleReturn();
    if (!back) return void loadConnectors();
    if ("denied" in back) {
      toast("error", back.area ? "No se autorizó la cuenta del área en Google." : MSG.googleDenied);
      return void loadConnectors();
    }
    if (back.area) {
      // Vuelve de autorizar la cuenta del área: se termina aquí y se abre Conectores para elegir el espacio.
      void api
        .areaChatFinish(back.code, back.state)
        .then((r) => toast("ok", `Cuenta del área conectada${r.correo ? ` (${r.correo})` : ""}: elige su espacio en Google Chat.`), (e) => toast("error", (e as Error).message))
        .finally(() => {
          void loadConnectors();
          setPanel({ id: "connectors" });
        });
      return;
    }
    // Vuelve de Google: se termina de conectar antes de leer el estado, para mostrarlo ya conectado.
    void api
      .googleFinish(back.code, back.state)
      .then((r) => toast("ok", `Google conectado como ${r.account}.`), (e) => toast("error", (e as Error).message))
      .finally(() => {
        void loadConnectors();
        if (onboarded) setPanel({ id: "connectors" });
      });
  }, [loadConnectors, toast, onboarded]);

  useEffect(() => {
    try {
      localStorage.setItem(COLLAPSE_KEY, collapsed ? "1" : "0");
    } catch {
      /* sin almacenamiento: no pasa nada */
    }
  }, [collapsed]);

  const toggleDesktop = useCallback(() => (inEditor ? setEditorCollapsed((c) => !c) : setCollapsed((c) => !c)), [inEditor]);
  /** Va a un chat (o a uno nuevo) desde cualquier página. */
  const goChat = useCallback(
    (id: string | null) => {
      navigate(chatPath(id));
      void open(id);
    },
    [open],
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        navigate(chatPath(null));
        void open(null);
      }
      if ((e.ctrlKey || e.metaKey) && e.key === "b") {
        e.preventDefault();
        toggleDesktop();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, toggleDesktop]);

  const toggleSidebar = useCallback(() => (isMobile.current.matches ? setMobileOpen((o) => !o) : toggleDesktop()), [toggleDesktop]);
  const closeMobile = useCallback(() => setMobileOpen(false), []);
  const onOpenFile = useCallback((a: Attachment, all: Attachment[]) => setViewer({ items: all, index: Math.max(0, all.findIndex((x) => x.id === a.id)) }), []);
  const onAction = useCallback(
    (a: NonNullable<NoticePart["action"]>, chatId?: string) => {
      if (a === "continue") return void chat.send("Continúa", []);
      if (a === "open-chat") return void (chatId && open(chatId));
      if (a === "open-connectors") return setPanel({ id: "connectors" });
      if (a === "open-automation") return void (chatId && navigate({ page: "editor", id: chatId, tab: "editor" }));
      setOnboardingAt(undefined);
      setOnboarding(true);
    },
    [open, chat.send],
  );

  const openLink = useCallback(
    (link: NoticeLink) => {
      if (link.tipo === "mensajes") return setPanel({ id: "messages", start: { para: link.persona } });
      if (link.tipo === "automatizacion") {
        setPanel(null);
        return navigate({ page: "lista", ver: link.id });
      }
      if (link.tipo === "recordatorios") return setPanel({ id: "notices" });
      if (link.tipo === "conectores") return setPanel({ id: "connectors" });
      setPanel(null);
      goChat(link.id);
    },
    [goChat],
  );
  // Lo que ya tiene delante: ese chat, o la lista de automatizaciones (un recordatorio sale siempre).
  // Lo que la persona ya tiene delante: ese chat, o la lista o el editor de esa automatización (lo que corrió ya se ve ahí).
  const routeId = route.page === "editor" ? route.id : null;
  const inView = useCallback(
    (n: Notice) =>
      (n.enlace?.tipo === "mensajes" && talking.current === n.enlace.persona) ||
      (n.clase === "automatizacion" && n.enlace?.tipo === "automatizacion" && (route.page === "lista" || (n.enlace.id === routeId && !n.ejecucion))),
    [route.page, routeId],
  );
  const notices = useNotices(openLink, inView);
  // «+N avisos» de la pila abre el panel de Avisos.
  const { setMore } = useToaster();
  useEffect(() => {
    setMore(() => setPanel({ id: "notices" }));
    return () => setMore(null);
  }, [setMore]);
  /** Lleva un pedido al chat, desde cualquier panel. */
  const askChat = useCallback(
    (text: string) => {
      setPanel(null);
      navigate(chatPath(null));
      void chat.ask(text);
    },
    [chat.ask],
  );

  const onMode = async (mode: PermissionMode) => {
    try {
      await api.setPermissionMode(mode);
      onSession({ ...session, user: { ...session.user, permissionMode: mode } });
    } catch (e) {
      onError((e as Error).message);
    }
  };

  const connectorsState = connectors.aggregate;
  const noticesCount = notices.unread + reminders.count;
  const messagesCount = people.unread;
  const automationsCount = automations.waiting;
  // Cuánto falta por leer, también en el título de la pestaña.
  const unread = messagesCount + notices.apart;
  useEffect(() => {
    document.title = unread ? `(${unread > 99 ? "99+" : unread}) Linky` : "Linky";
  }, [unread]);
  // El chat abierto cuenta como trabajando desde que se envía, antes de que el servidor lo confirme.
  const working = useMemo(() => (chat.busy && activeId ? new Set([...chat.working, activeId]) : chat.working), [chat.busy, chat.working, activeId]);
  // La barra no se vuelve a dibujar con cada tanda de texto del chat.
  const sidebar = useMemo(
    () => (
      <Sidebar
        session={session}
        collapsed={sidebarCollapsed}
        mobileOpen={mobileOpen}
        conversations={conversations}
        activeId={activeId}
        working={working}
        unseen={unseen}
        connectorsState={connectorsState}
        onToggle={toggleSidebar}
        onNew={() => {
          goChat(null);
          closeMobile();
        }}
        onOpen={(id) => {
          goChat(id);
          closeMobile();
        }}
        onRename={(id, t) => void rename(id, t)}
        onDelete={(id) => void remove(id)}
        onConnectors={() => {
          setPanel({ id: "connectors" });
          closeMobile();
        }}
        onNotices={() => {
          setPanel({ id: "notices" });
          closeMobile();
        }}
        noticesCount={noticesCount}
        onMessages={() => {
          setPanel({ id: "messages", start: null });
          closeMobile();
        }}
        messagesCount={messagesCount}
        onAutomations={() => {
          setPanel(null);
          navigate(AUTO);
          closeMobile();
        }}
        automationsCount={automationsCount}
        onMemory={() => {
          setPanel({ id: "memory" });
          closeMobile();
        }}
        onUso={() => {
          setPanel({ id: "uso" });
          closeMobile();
        }}
        onAzure={() => {
          setPanel({ id: "azure" });
          closeMobile();
        }}
        onHours={() => {
          setPanel({ id: "hours" });
          closeMobile();
        }}
        onReview={() => {
          setPanel({ id: "review" });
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
          setPanel({ id: "admin" });
          closeMobile();
        }}
        onAi={() => {
          setPanel({ id: "ai" });
          closeMobile();
        }}
        onPassword={() => {
          setPanel({ id: "password" });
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
    [session, sidebarCollapsed, mobileOpen, conversations, activeId, working, unseen, connectorsState, noticesCount, messagesCount, automationsCount, toggleSidebar, closeMobile, goChat, rename, remove, clearAll, toast, loadConnectors],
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
    return (
      <GooglePageContext.Provider value={googlePage}>
        <Onboarding session={session} startAt={onboardingAt} connectors={connectors} onClose={() => void finishOnboarding()} onFinish={() => void finishOnboarding()} />
      </GooglePageContext.Provider>
    );
  }

  return (
    <GooglePageContext.Provider value={googlePage}>
      <div className={`app ${sidebarCollapsed ? "is-collapsed" : ""}`}>
        {sidebar}
        {onAutomations ? (
          <AutomationsPage
            route={route}
            session={session}
            automations={automations}
            people={people}
            notices={notices}
            onAsk={askChat}
            onOpenChat={(id) => goChat(id)}
            initial={autoDraft}
            onSetup={(arreglo) => {
              // Azure, con su configuración inicial; la IA, en su panel (del admin); lo demás, en Conectores.
              if (arreglo === "ia") return isAdmin(session.user) ? setPanel({ id: "ai" }) : setPanel({ id: "messages", start: null });
              if (arreglo !== "azure") return setPanel({ id: "connectors" });
              setOnboardingAt(undefined);
              setOnboarding(true);
            }}
            onToggleSidebar={toggleSidebar}
          />
        ) : (
        <ChatView
          chat={chat}
          onMode={(m) => void onMode(m)}
          banner={<ReminderBanner state={reminders} onRegister={(prompt) => void chat.ask(prompt)} onOpenSettings={() => setPanel({ id: "notices" })} />}
          session={session}
          sidebarCollapsed={sidebarCollapsed}
          onToggleSidebar={toggleSidebar}
          onOpenFile={onOpenFile}
          onAction={onAction}
        />
        )}
        <NoticesPanel open={showing("notices")} onClose={closePanel} notices={notices} reminders={reminders} onRegister={askChat} />
        <UsoPanel open={showing("uso")} onClose={closePanel} />
        <MemoryPanel open={showing("memory")} onClose={closePanel} />
        <AzurePanel open={showing("azure")} onClose={closePanel} session={session} onAsk={askChat} onSchedule={newAutomation} onMessage={(start: MessageStart) => setPanel({ id: "messages", start })} />
        {multi && <MessagesPanel open={showing("messages")} onClose={closePanel} session={session} people={people} notices={notices} start={panel?.id === "messages" ? panel.start : null} onPerson={onPerson} onAsk={askChat} onAutomate={newAutomation} />}
        <HoursPanel open={showing("hours")} onClose={closePanel} session={session} />
        {roleCan(session.user.role).teamView && <ReviewPanel open={showing("review")} onClose={closePanel} session={session} />}
        {canManagePeople(session.user, session.tenancy) && <PeoplePanel open={showing("admin")} onClose={closePanel} session={session} />}
        {isAdmin(session.user) && <AiPanel open={showing("ai")} onClose={closePanel} />}
        {multi && <PasswordDialog role={session.user.role} open={showing("password")} onClose={closePanel} />}
        <NoticeToasts notices={notices} />
        <ConnectorsPanel open={showing("connectors")} onClose={closePanel} state={connectors} onProfile={(at) => { setOnboardingAt(at); setOnboarding(true); }} />
        <FileViewer items={viewer?.items ?? []} index={viewer?.index ?? 0} onClose={() => setViewer(null)} onIndex={(i) => setViewer((v) => (v ? { ...v, index: i } : v))} />
        {!session.ai.configured && <span className="sr-only">Modo de acciones directas: el asistente de IA no está configurado.</span>}
      </div>
    </GooglePageContext.Provider>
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
  if (session.user.mustChangePassword) return <FirstPasswordScreen role={session.user.role} onDone={entered} onLogout={() => void leave()} />;
  return (
    <SessionContext.Provider value={session}>
      <Workspace session={session} onSession={setSession} />
    </SessionContext.Provider>
  );
}
