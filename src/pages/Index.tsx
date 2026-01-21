import { useState, useEffect } from 'react';
import { Shield } from 'lucide-react';
import { BGChecker } from '@/components/BGChecker';

const DEFAULT_URL = 'https://www.pm.pa.gov.br/bg-e-adit/category/2154-janeiro.html';
const STORAGE_KEY = 'pmpa-bg-url';

const Index = () => {
  const [url, setUrl] = useState(() => {
    const saved = localStorage.getItem(STORAGE_KEY);
    return saved || DEFAULT_URL;
  });

  const handleUrlChange = (newUrl: string) => {
    setUrl(newUrl);
    localStorage.setItem(STORAGE_KEY, newUrl);
  };

  return (
    <div className="min-h-screen flex flex-col">
      {/* Header */}
      <header className="pt-8 pb-4 px-4">
        <div className="max-w-md mx-auto text-center space-y-3">
          <div className="flex items-center justify-center gap-3">
            <div className="w-12 h-12 rounded-xl bg-primary flex items-center justify-center shadow-lg">
              <Shield className="w-7 h-7 text-primary-foreground" />
            </div>
          </div>
          <div>
            <h1 className="text-2xl font-bold text-foreground">
              Verificador de BG
            </h1>
            <p className="text-sm text-muted-foreground mt-1">
              Polícia Militar do Pará
            </p>
          </div>
        </div>
      </header>

      {/* Main content */}
      <main className="flex-1 flex items-start justify-center px-4 pt-8 pb-12">
        <BGChecker defaultUrl={url} onUrlChange={handleUrlChange} />
      </main>

      {/* Footer */}
      <footer className="py-6 px-4 border-t border-border/50">
        <div className="max-w-md mx-auto text-center space-y-2">
          <p className="text-xs text-muted-foreground">
            Ferramenta de uso pessoal para verificação rápida do Boletim Geral.
          </p>
          <p className="text-xs text-muted-foreground">
            Não armazena credenciais. Utilize sua sessão autenticada no navegador.
          </p>
        </div>
      </footer>
    </div>
  );
};

export default Index;
