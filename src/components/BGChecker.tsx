import { useState } from 'react';
import { Search, Settings, Clock, XCircle, Loader2, FileText, Download } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { Label } from '@/components/ui/label';
import { fetchBGStatus, formatDate, BGItem, BGResponse, BGCredentials } from '@/lib/bg-api';
import { SettingsDialog } from './SettingsDialog';
import { toast } from 'sonner';
import { BGDatePicker } from '@/components/BGDatePicker';
import { supabase } from '@/integrations/supabase/client';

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
  const [downloadingLink, setDownloadingLink] = useState<string | null>(null);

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

  const extractFilenameFromDisposition = (contentDisposition: string | null): string | null => {
    if (!contentDisposition) return null;
    // Ex: attachment; filename="BG N.º 12.pdf"; filename*=UTF-8''BG%20N.%C2%BA%2012.pdf
    const filenameStar = contentDisposition.match(/filename\*=UTF-8''([^;]+)/i)?.[1];
    if (filenameStar) {
      try {
        return decodeURIComponent(filenameStar.replace(/"/g, '').trim());
      } catch {
        return filenameStar.replace(/"/g, '').trim();
      }
    }
    const filename = contentDisposition.match(/filename=([^;]+)/i)?.[1];
    if (!filename) return null;
    return filename.replace(/"/g, '').trim();
  };

  const handleDirectDownload = async (item: BGItem) => {
    setDownloadingLink(item.link);
    try {
      const { data, error, response } = await supabase.functions.invoke('download-bg', {
        body: { url: item.link, credentials }
      });

      if (error) {
        toast.error('Falha no download direto', {
          description: error.message || 'Não foi possível baixar o arquivo.'
        });
        return;
      }

      const blob = data as Blob;
      if (!(blob instanceof Blob)) {
        toast.error('Falha no download direto', {
          description: 'Resposta inesperada do servidor.'
        });
        return;
      }

      const filename =
        extractFilenameFromDisposition(response?.headers.get('content-disposition') ?? null) ??
        `${item.title.replace(/\s+/g, ' ').trim()}.pdf`;

      const blobUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = blobUrl;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(blobUrl);

      toast.success('Download iniciado');
    } catch (e) {
      toast.error('Falha no download direto', {
        description: e instanceof Error ? e.message : 'Erro desconhecido.'
      });
    } finally {
      setDownloadingLink(null);
    }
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
                          className="rounded-xl border border-border bg-card px-4 py-3"
                        >
                          <div className="flex items-start justify-between gap-3">
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-2">
                                <span
                                  className={
                                    item.isAdit
                                      ? 'inline-flex items-center rounded-full bg-muted px-2 py-0.5 text-[11px] font-medium text-muted-foreground'
                                      : 'inline-flex items-center rounded-full bg-primary/10 px-2 py-0.5 text-[11px] font-medium text-primary'
                                  }
                                >
                                  {item.isAdit ? 'ADIT / Anexo' : 'BG principal'}
                                </span>
                                {item.number && (
                                  <span className="text-[11px] text-muted-foreground">Nº {item.number}</span>
                                )}
                              </div>

                              <p className="mt-2 whitespace-normal break-words text-sm font-medium leading-snug text-foreground">
                                {item.title}
                              </p>
                            </div>

                            <div className="shrink-0">
                              <Button
                                variant="outline"
                                size="sm"
                                onClick={() => handleDirectDownload(item)}
                                disabled={downloadingLink === item.link}
                                className="h-9"
                              >
                                {downloadingLink === item.link ? (
                                  <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                                ) : (
                                  <Download className="w-4 h-4 mr-2" />
                                )}
                                Baixar PDF
                              </Button>
                            </div>
                          </div>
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
                      onClick={() => handleDirectDownload(result.lastBG!)}
                    className="w-full h-11"
                      disabled={downloadingLink === result.lastBG.link}
                  >
                      {downloadingLink === result.lastBG.link ? (
                        <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                      ) : (
                        <FileText className="w-4 h-4 mr-2" />
                      )}
                      Baixar Último BG ({result.lastBG.date})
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
