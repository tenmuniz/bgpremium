import { useState } from 'react';
import { Settings } from 'lucide-react';
import { BGChecker } from '@/components/BGChecker';
import { SettingsDialog } from '@/components/SettingsDialog';
import bgBadge from '@/assets/bg-badge-hero-transparent.png';
import { BGBadgeImage } from '@/components/BGBadgeImage';

const Index = () => {
  const [settingsOpen, setSettingsOpen] = useState(false);

  return (
    <div className="min-h-screen flex flex-col">
      {/* Header */}
      <header className="pt-8 pb-4 px-4 relative">
        <button
          onClick={() => setSettingsOpen(true)}
          className="absolute right-4 top-8 p-2 rounded-full hover:bg-muted/50 transition-colors"
          title="Configurações"
          aria-label="Abrir configurações"
        >
          <Settings className="w-5 h-5 text-muted-foreground" />
        </button>

        <div className="max-w-md mx-auto text-center space-y-3">
          <div className="flex items-center justify-center gap-3">
            <BGBadgeImage
              src={bgBadge}
              alt="Boletim Geral"
              className="h-32 w-32 object-contain drop-shadow-xl animate-in zoom-in-50 fade-in duration-700"
            />
          </div>
          <div>
            <h1 className="text-2xl font-bold text-foreground">
              Consulta BG
            </h1>
            <p className="text-sm text-muted-foreground mt-1">
              20ª Companhia Independente · PMPA
            </p>
            <p className="text-xs text-muted-foreground mt-1">
              Boletim Geral – Acesso Rápido
            </p>
          </div>
        </div>
      </header>

      {/* Main content */}
      <main className="flex-1 flex items-start justify-center px-4 pt-8 pb-12">
        <BGChecker />
      </main>

      {/* Footer */}
      <footer className="py-6 px-4 border-t border-border/50">
        <div className="max-w-md mx-auto text-center space-y-2">
          <p className="text-xs text-muted-foreground">
            Ferramenta de uso pessoal para verificação rápida do Boletim Geral.
          </p>
          <p className="text-xs text-muted-foreground">
            Se configurado, pode usar credenciais salvas neste dispositivo para autenticar e buscar automaticamente.
          </p>
        </div>
      </footer>

      <SettingsDialog
        open={settingsOpen}
        onOpenChange={setSettingsOpen}
        onSaveCredentials={() => { /* credentials handled elsewhere if needed */ }}
      />
    </div>
  );
};

export default Index;
