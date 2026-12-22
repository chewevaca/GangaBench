import {Component, ErrorInfo, ReactNode} from 'react';
import {AlertCircle} from 'lucide-react';

interface ErrorBoundaryProps {
  children: ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = {
    hasError: false,
    message: '',
  };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    let readable = 'Ha ocurrido un error inesperado al cargar la aplicación.';
    if (error.message.includes('Quota exceeded')) {
      readable =
        'Se ha superado la cuota diaria gratuita de la base de datos. La cuota se restablece a medianoche (hora del Pacífico).';
    } else if (error.message.includes('permission-denied') || error.message.includes('Missing or insufficient permissions')) {
      readable = 'No hay permisos suficientes para completar esta operación en la base de datos.';
    }
    return {hasError: true, message: readable};
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('Uncaught app error:', error, info.componentStack);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="flex min-h-screen items-center justify-center bg-[#F4F5F7] p-6">
          <div className="max-w-md rounded-2xl border border-[#E2E6EC] bg-white p-6 text-center">
            <AlertCircle className="mx-auto h-8 w-8 text-[#B91C1C]" aria-hidden="true" />
            <h1 className="mt-3 font-display text-lg font-bold text-[#0F172A]">
              No se pudo mostrar la vista
            </h1>
            <p className="mt-2 text-sm text-[#475569]">{this.state.message}</p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="mt-5 inline-flex min-h-[42px] items-center rounded-lg bg-[#0E5A8A] px-5 text-sm font-semibold text-white transition-colors hover:bg-[#0A466C]"
            >
              Recargar página
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
