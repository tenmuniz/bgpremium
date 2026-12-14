import { useEffect, useState } from 'react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Loader2, MessageCircle, Plus, Trash2, User, Users } from 'lucide-react';
import { Switch } from '@/components/ui/switch';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs';
import { Badge } from '@/components/ui/badge';
import { toast } from 'sonner';
import { supabase } from '@/integrations/supabase/client';
import { ScheduleSettings } from '@/components/ScheduleSettings';
import { EmailSettings } from '@/components/EmailSettings';

interface SettingsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

interface Recipient {
  id: string;
  name: string;
  phone: string;
  active: boolean;
  kind: 'contact' | 'group';
  summary: boolean;
}

const sanitizePhone = (raw: string) => raw.replace(/\D+/g, '');

const formatPhoneDisplay = (p: string) => {
  if (!/^\d{10,15}$/.test(p)) return p;
  if (p.length >= 12) {
    const cc = p.slice(0, p.length - 11);
    const ddd = p.slice(-11, -9);
    const a = p.slice(-9, -4);
    const b = p.slice(-4);
    return `+${cc} ${ddd} ${a}-${b}`;
  }
  return p;
};

const formatGroupDisplay = (p: string) => {
  if (p.endsWith('@g.us')) return `Grupo • ${p.replace('@g.us', '').slice(0, 14)}…`;
  return p;
};

export function SettingsDialog({ open, onOpenChange }: SettingsDialogProps) {
  const [recipients, setRecipients] = useState<Recipient[]>([]);
  const [loadingList, setLoadingList] = useState(false);
  const [tab, setTab] = useState<'contact' | 'group'>('contact');
  const [newName, setNewName] = useState('');
  const [newTarget, setNewTarget] = useState('');
  const [adding, setAdding] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);

  const loadRecipients = async () => {
    setLoadingList(true);
    try {
      const { data, error } = await supabase.functions.invoke('whatsapp-recipients', {
        body: { action: 'list' },
      });
      if (error) throw error;
      setRecipients((data as { recipients: Recipient[] })?.recipients ?? []);
      } catch (e: unknown) {
      const message = e instanceof Error ? e.message : String(e);
      const isFetchError =
        message.includes('Failed to send a request') ||
        message.includes('FunctionsFetchError') ||
        message.includes('Edge Function');
      toast.error('Erro ao carregar destinatários', {
        description: isFetchError
          ? 'Não foi possível conectar à Edge Function whatsapp-recipients. Verifique se a função está publicada (supabase functions deploy) e se o CORS está liberado.'
          : message,
      });
      console.error('[whatsapp-recipients:list]', e);
    } finally {
      setLoadingList(false);
    }
  };

  useEffect(() => {
    if (open) loadRecipients();
  }, [open]);

  const handleAdd = async () => {
    if (!newName.trim()) {
      toast.error('Informe um nome');
      return;
    }
    const target = newTarget.trim();
    if (!target) {
      toast.error(tab === 'contact' ? 'Informe o número' : 'Informe o link do grupo');
      return;
    }

    if (tab === 'contact') {
      const phone = sanitizePhone(target);
      if (!/^\d{10,15}$/.test(phone)) {
        toast.error('Número inválido', {
          description: 'Use DDI + DDD + número, ex.: 5591999999999',
        });
        return;
      }
    }

    setAdding(true);
    try {
      const payload =
        tab === 'contact'
          ? { action: 'create', name: newName.trim(), phone: sanitizePhone(target), kind: 'contact' }
          : { action: 'create', name: newName.trim(), phone: target, kind: 'group' };

      const { data, error } = await supabase.functions.invoke('whatsapp-recipients', {
        body: payload,
      });
      if (error) throw error;
      const r = data as { recipient?: Recipient; error?: string };
      if (r.error) throw new Error(r.error);
      setRecipients((prev) => [...prev, r.recipient!]);
      setNewName('');
      setNewTarget('');
      toast.success(tab === 'contact' ? 'Contato adicionado' : 'Grupo adicionado');
      } catch (e: unknown) {
      const message = e instanceof Error ? e.message : 'Erro desconhecido';
      const isFetchError =
        message.includes('Failed to send a request') || message.includes('FunctionsFetchError');
      toast.error('Falha ao adicionar', {
        description: isFetchError
          ? 'Falha ao conectar na Edge Function. Verifique se whatsapp-recipients está deployada.'
          : message,
      });
      console.error('[whatsapp-recipients:create]', e);
    } finally {
      setAdding(false);
    }
  };

  const handleToggle = async (id: string, active: boolean) => {
    setBusyId(id);
    try {
      const { error } = await supabase.functions.invoke('whatsapp-recipients', {
        body: { action: 'update', id, active },
      });
      if (error) throw error;
      setRecipients((prev) => prev.map((r) => (r.id === id ? { ...r, active } : r)));
      } catch (e: unknown) {
      const message = e instanceof Error ? e.message : String(e);
      const isFetchError = message.includes('Failed to send a request');
      toast.error('Falha ao atualizar', {
        description: isFetchError ? 'Erro de conexão com a Edge Function.' : undefined,
      });
      console.error('[whatsapp-recipients:update]', e);
    } finally {
      setBusyId(null);
    }
  };

  // Marca quem recebe o resumo por IA, além do PDF (que vai para todos os ativos).
  const handleToggleSummary = async (id: string, summary: boolean) => {
    setBusyId(id);
    try {
      const { error } = await supabase.functions.invoke('whatsapp-recipients', {
        body: { action: 'update', id, summary },
      });
      if (error) throw error;
      setRecipients((prev) => prev.map((r) => (r.id === id ? { ...r, summary } : r)));
    } catch (e: unknown) {
      toast.error('Falha ao atualizar', { description: e instanceof Error ? e.message : undefined });
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (id: string) => {
    setBusyId(id);
    try {
      const { error } = await supabase.functions.invoke('whatsapp-recipients', {
        body: { action: 'delete', id },
      });
      if (error) throw error;
      setRecipients((prev) => prev.filter((r) => r.id !== id));
      toast.success('Destinatário removido');
      } catch (e: unknown) {
      const message = e instanceof Error ? e.message : String(e);
      const isFetchError = message.includes('Failed to send a request');
      toast.error('Falha ao remover', {
        description: isFetchError ? 'Erro de conexão com a Edge Function.' : undefined,
      });
      console.error('[whatsapp-recipients:delete]', e);
    } finally {
      setBusyId(null);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Configurações</DialogTitle>
          <DialogDescription>
            Destinatários que receberão o BG via WhatsApp e por e-mail.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4 py-4">
          <ScheduleSettings open={open} />
          <div className="rounded-lg border border-border/60 p-4 space-y-3">
            <div className="flex items-center gap-2">
              <MessageCircle className="w-4 h-4 text-muted-foreground" />
              <p className="text-sm font-medium">WhatsApp</p>
            </div>
            <Tabs value={tab} onValueChange={(v) => { setTab(v as 'contact' | 'group'); setNewTarget(''); }}>
              <TabsList className="grid w-full grid-cols-2">
                <TabsTrigger value="contact" className="gap-1.5">
                  <User className="w-3.5 h-3.5" /> Contato
                </TabsTrigger>
                <TabsTrigger value="group" className="gap-1.5">
                  <Users className="w-3.5 h-3.5" /> Grupo
                </TabsTrigger>
              </TabsList>

              <TabsContent value="contact" className="space-y-2 mt-3">
                <p className="text-xs text-muted-foreground">
                  Formato: DDI + DDD + número (ex.: 5591999999999).
                </p>
                <div className="grid grid-cols-[1fr_1fr_auto] gap-2">
                  <Input
                    placeholder="Nome"
                    value={newName}
                    onChange={(e) => setNewName(e.target.value)}
                    maxLength={100}
                  />
                  <Input
                    placeholder="5591999999999"
                    value={newTarget}
                    onChange={(e) => setNewTarget(e.target.value)}
                    inputMode="numeric"
                    maxLength={20}
                  />
                  <Button onClick={handleAdd} disabled={adding} size="sm">
                    {adding ? <Loader2 className="w-4 h-4 animate-spin" /> : <Plus className="w-4 h-4" />}
                  </Button>
                </div>
              </TabsContent>

              <TabsContent value="group" className="space-y-2 mt-3">
                <p className="text-xs text-muted-foreground">
                  Cole o link do grupo (no WhatsApp: nome do grupo → "Convidar via link" → "Copiar link").
                </p>
                <div className="grid grid-cols-1 gap-2">
                  <Input
                    placeholder="Nome do grupo (rótulo)"
                    value={newName}
                    onChange={(e) => setNewName(e.target.value)}
                    maxLength={100}
                  />
                  <div className="grid grid-cols-[1fr_auto] gap-2">
                    <Input
                      placeholder="https://chat.whatsapp.com/XXXXXXXXXXXX"
                      value={newTarget}
                      onChange={(e) => setNewTarget(e.target.value)}
                      maxLength={200}
                    />
                    <Button onClick={handleAdd} disabled={adding} size="sm">
                      {adding ? <Loader2 className="w-4 h-4 animate-spin" /> : <Plus className="w-4 h-4" />}
                    </Button>
                  </div>
                </div>
              </TabsContent>
            </Tabs>

            <div className="space-y-2 pt-2 border-t border-border/40">
              <p className="text-[11px] text-muted-foreground leading-relaxed">
                <strong className="font-medium text-foreground">BG</strong> envia o PDF ·{' '}
                <strong className="font-medium text-foreground">Resumo</strong> envia também o resumo por IA —
                marque só quem deve receber o resumo.
              </p>
              {loadingList ? (
                <div className="flex justify-center py-4">
                  <Loader2 className="w-4 h-4 animate-spin text-muted-foreground" />
                </div>
              ) : recipients.length === 0 ? (
                <p className="text-xs text-muted-foreground italic text-center py-2">
                  Nenhum destinatário cadastrado.
                </p>
              ) : (
                recipients.map((r) => (
                  <div
                    key={r.id}
                    className="flex items-center justify-between gap-2 rounded-md border border-border/40 px-3 py-2"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <p className="text-sm font-medium truncate">{r.name}</p>
                        <Badge variant="secondary" className="text-[10px] px-1.5 py-0 h-4 gap-1">
                          {r.kind === 'group' ? (
                            <><Users className="w-2.5 h-2.5" /> Grupo</>
                          ) : (
                            <><User className="w-2.5 h-2.5" /> Contato</>
                          )}
                        </Badge>
                      </div>
                      <p className="text-xs text-muted-foreground truncate">
                        {r.kind === 'group' ? formatGroupDisplay(r.phone) : formatPhoneDisplay(r.phone)}
                      </p>
                    </div>
                    <div className="flex flex-col items-center gap-1">
                      <Switch
                        checked={r.active}
                        disabled={busyId === r.id}
                        onCheckedChange={(v) => handleToggle(r.id, v)}
                      />
                      <span className="text-[9px] leading-none text-muted-foreground">BG</span>
                    </div>
                    <div className="flex flex-col items-center gap-1">
                      <Switch
                        checked={r.summary}
                        disabled={busyId === r.id}
                        onCheckedChange={(v) => handleToggleSummary(r.id, v)}
                      />
                      <span className="text-[9px] leading-none text-muted-foreground">Resumo</span>
                    </div>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-8 w-8 text-destructive hover:text-destructive"
                      disabled={busyId === r.id}
                      onClick={() => handleDelete(r.id)}
                    >
                      {busyId === r.id ? (
                        <Loader2 className="w-4 h-4 animate-spin" />
                      ) : (
                        <Trash2 className="w-4 h-4" />
                      )}
                    </Button>
                  </div>
                ))
              )}
            </div>
          </div>

          <EmailSettings open={open} />
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} className="w-full sm:w-auto">
            Fechar
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
