/** Si la interfaz falla al dibujarse, la persona ve qué hacer en vez de una pantalla vacía. */
import { Component, type ReactNode } from "react";
import { Mascot } from "./brand";

export class ErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  override render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div className="locked" role="alert">
        <Mascot size={96} />
        <h1>Algo falló al mostrar Linky</h1>
        <p>Tus datos están bien. Vuelve a cargar la página; si Linky se acaba de actualizar, con eso basta.</p>
        <button type="button" className="btn btn--primary btn--md" onClick={() => window.location.reload()}>
          <span>Volver a cargar</span>
        </button>
      </div>
    );
  }
}
