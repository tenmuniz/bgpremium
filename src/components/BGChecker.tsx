import { useState } from 'react';
import { Search, ExternalLink, Settings, Clock, CheckCircle2, XCircle, Loader2, FileText } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { Label } from '@/components/ui/label';
import { fetchBGStatus, formatDate, BGItem, BGResponse, BGCredentials } from '@/lib/bg-api';
import { SettingsDialog } from './SettingsDialog';
import { toast } from 'sonner';
import { BGDatePicker } from '@/components/BGDatePicker';

interface BGCheckerProps {
  defaultUrl: string;
  onUrlChange: (url: string) => void;
  credentials?: BGCredentials;
  onCredentialsChange: (credentials?: BGCredentials) => void;
}

export function BGChecker({ defaultUrl, onUrlChange, credentials, onCredentialsChange }: BGCheckerProps) {
  const [isLoading, setIsLoading] = useState(false);
  const [result, setResult] = useState<BGResponse | null>(null);
  const [includeAdit, setIncludeAdit] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [url, setUrl] = useState(defaultUrl);
  const [selectedDate, setSelectedDate] = useState<Date>(() => new Date());

  const selectedDateStr = formatDate(selectedDate);

  const isSelectedDateToday = (() => {
    const now = new Date();
    return (
      selectedDate.getFullYear() === now.getFullYear() &&
      selectedDate.getMonth() === now.getMonth() &&
      selectedDate.getDate() === now.getDate()
    );
  })();

  const matchedItems = (() => {
    if (!result?.success) return [] as BGItem[];
    return result.items
      .filter((i) => i.date === selectedDateStr)
      .filter((i) => (includeAdit ? true : !i.isAdit));
  })();

  const handleCheck = async () => {
    setIsLoading(true);
    setResult(null);

    try {
      const response = await fetchBGStatus(url, includeAdit, credentials, selectedDateStr);
      setResult(response);

      if (response.success && response.auth?.attempted && response.auth.success) {
        toast.success('Login realizado com sucesso');
      }

      if (!response.success) {
        toast.error('Erro ao verificar', {
          description: response.error
        });
      }
    } catch (error) {
      toast.error('Erro de conexão', {
        description: 'Não foi possível conectar ao servidor'
      });
    } finally {
      setIsLoading(false);
    }
  };

  const handleOpenBG = (item: BGItem) => {
    window.open(item.link, '_blank', 'noopener,noreferrer');
  };

  const handleUrlSave = (newUrl: string) => {
    setUrl(newUrl);
    onUrlChange(newUrl);
    setResult(null);
  };

  const handleCredentialsSave = (next?: BGCredentials) => {
    onCredentialsChange(next);
    setResult(null);
  };

  return (
    <div className="w-full max-w-md mx-auto space-y-6">
      {/* Header com data */}
      <div className="text-center space-y-1">
        <p className="text-sm text-muted-foreground">Verificando para</p>
        <div className="pt-2">
          <BGDatePicker value={selectedDate} onChange={setSelectedDate} />
        </div>
      </div>

      {/* Botão principal */}
      <Button
        onClick={handleCheck}
        disabled={isLoading}
        className="btn-hero w-full h-16 text-lg rounded-xl"
        size="lg"
      >
        {isLoading ? (
          <>
            <Loader2 className="w-5 h-5 mr-2 animate-spin" />
            Verificando...
          </>
        ) : (
          <>
            <Search className="w-5 h-5 mr-2" />
            {isSelectedDateToday ? 'Verificar BG de Hoje' : `Verificar BG (${selectedDateStr})`}
          </>
        )}
      </Button>

      {/* Opção de incluir ADIT */}
      <div className="flex items-center justify-center gap-3">
        <Switch
          id="include-adit"
          checked={includeAdit}
          onCheckedChange={setIncludeAdit}
        />
        <Label htmlFor="include-adit" className="text-sm text-muted-foreground cursor-pointer">
          Incluir ADIT. BG
        </Label>
      </div>

      {/* Resultado */}
      {result && (
        <div className="card-elevated p-6 space-y-4 animate-in fade-in-50 slide-in-from-bottom-4 duration-300">
          {result.auth?.attempted && (
            <p
              className={
                result.auth.success
                  ? 'text-sm font-medium text-success text-center'
                  : 'text-sm font-medium text-destructive text-center'
              }
            >
              {result.auth.success ? 'Login realizado com sucesso' : 'Falha no login (verifique usuário/senha)'}
            </p>
          )}
          {result.success ? (
            <>
              {matchedItems.length > 0 ? (
                <div className="space-y-4">
                  <div className="flex items-center justify-center gap-2">
                    <span className="status-badge status-published">
                      <span className="pulse-dot bg-success" />
                      {isSelectedDateToday ? 'Publicado hoje' : 'Publicado'}
                    </span>
                  </div>
                  
                  <div className="space-y-2">
                    <p className="text-center text-sm text-muted-foreground">
                      Documentos de <span className="font-medium text-foreground">{selectedDateStr}</span>
                    </p>

                    <div className="space-y-2">
                      {matchedItems.map((item) => (
                        <div
                          key={item.link}
                          className="flex items-center justify-between gap-3 rounded-lg border border-border bg-card px-3 py-2"
                        >
                          <div className="min-w-0">
                            <p className="truncate text-sm font-medium text-foreground">{item.title}</p>
                            <p className="text-xs text-muted-foreground">
                              {item.isAdit ? 'ADIT / Anexo' : 'BG'}
                              {item.number ? ` • Nº ${item.number}` : ''}
                            </p>
                          </div>

                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => handleOpenBG(item)}
                            className="shrink-0"
                          >
                            <ExternalLink className="w-4 h-4 mr-2" />
                            Abrir / Download
                          </Button>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              ) : (
                <div className="space-y-4">
                  <div className="flex items-center justify-center gap-2">
                    <span className="status-badge status-pending">
                      <Clock className="w-4 h-4" />
                      Ainda não publicado
                    </span>
                  </div>
                  
                  <p className="text-center text-sm text-muted-foreground">
                    Nenhum documento foi encontrado para <span className="font-medium text-foreground">{selectedDateStr}</span>.
                  </p>
                </div>
              )}

              {/* Último BG disponível */}
              {result.lastBG && (
                <div className="pt-4 border-t border-border">
                  <Button
                    variant="outline"
                    onClick={() => handleOpenBG(result.lastBG!)}
                    className="w-full h-11"
                  >
                    <FileText className="w-4 h-4 mr-2" />
                    Abrir Último BG ({result.lastBG.date})
                  </Button>
                </div>
              )}

              {/* Info de itens encontrados */}
              <p className="text-xs text-center text-muted-foreground pt-2">
                {result.items.length} item(s) encontrado(s) na página
              </p>
            </>
          ) : (
            <div className="flex flex-col items-center gap-3 py-4">
              <XCircle className="w-12 h-12 text-destructive" />
              <p className="text-center text-destructive font-medium">Erro ao verificar</p>
              <p className="text-center text-sm text-muted-foreground">{result.error}</p>
            </div>
          )}
        </div>
      )}

      {/* Botão de configurações */}
      <div className="flex justify-center pt-4">
        <Button
          variant="ghost"
          size="sm"
          onClick={() => setShowSettings(true)}
          className="text-muted-foreground hover:text-foreground"
        >
          <Settings className="w-4 h-4 mr-2" />
          Configurações
        </Button>
      </div>

      <SettingsDialog
        open={showSettings}
        onOpenChange={setShowSettings}
        currentUrl={url}
        onSave={handleUrlSave}
        credentials={credentials}
        onSaveCredentials={handleCredentialsSave}
      />
    </div>
  );
}
