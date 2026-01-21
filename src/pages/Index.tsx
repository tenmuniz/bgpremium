import { BGChecker } from '@/components/BGChecker';
import bgBadge from '@/assets/bg-badge-app-transparent.png';

const Index = () => {
  return (
    <div className="min-h-screen flex flex-col">
      {/* Header */}
      <header className="pt-8 pb-4 px-4">
        <div className="max-w-md mx-auto text-center space-y-3">
          <div className="flex items-center justify-center gap-3">
            <div className="h-24 w-24 rounded-2xl bg-background/60 backdrop-blur-sm ring-1 ring-border shadow-lg flex items-center justify-center">
              <img
                src={bgBadge}
                alt="Boletim Geral"
                className="h-20 w-20 object-contain"
                loading="eager"
                fetchPriority="high"
                decoding="async"
              />
            </div>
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
    </div>
  );
};

export default Index;
