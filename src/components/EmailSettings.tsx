import { useEffect, useState } from 'react';
import { Loader2, Mail, Plus, Trash2, Send, AlertTriangle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { toast } from 'sonner';
import { supabase } from '@/integrations/supabase/client';

interface EmailRecipient {
  id: string;
  name: string;
  email: string;
  active: boolean;
}

type Provider = 'resend' | 'gmail' | null;

const providerLabel = (p: Provider) =>
  p === 'resend' ? 'Resend' : p === 'gmail' ? 'Gmail' : null;

export function EmailSettings({ open }: { open: boolean }) {
  const [recipients, setRecipients] = useState<EmailRecipient[]>([]);
  const [provider, setProvider] = useState<Provider>(null);
  const [loading, setLoading] = useState(false);
  const [newName, setNewName] = useState('');
  const [newEmail, setNewEmail] = useState('');
  const [adding, setAdding] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [testing, setTesting] = useState(false);

  const load = async () => {
    setLoading(true);
    try {
      const { data, error } = await supabase.functions.invoke('email-recipients', {
        body: { action: 'list' },
      });
      if (error) throw error;
      const r = data as { recipients?: EmailRecipient[]; provider?: Provider; error?: string };
      if (r?.error) throw new Error(r.error);
      setRecipients(r?.recipients ?? []);
      setProvider(r?.provider ?? null);
    } catch (e: unknown) {
      const message = e instanceof Error ? e.message : String(e);
      toast.error('Erro ao carregar e-mails', {
        description: message.includes('Failed to send a request')
          ? 'A Edge Function email-recipients não respondeu. Publique a função e rode a migração da tabela email_recipients.'
          : message,
      });
      console.error('[email-recipients:list]', e);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (open) load();
  }, [open]);

  const handleAdd = async () => {
    const name = newName.trim();
    const email = newEmail.trim();
    if (!name) return toast.error('Informe um nome');
    if (!/^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(email)) return toast.error('E-mail inválido');

    setAdding(true);
    try {
      const { data, error } = await supabase.functions.invoke('email-recipients', {
        body: { action: 'create', name, email },
      });
      if (error) throw error;
      const r = data as { recipient?: EmailRecipient; error?: string };
      if (r?.error) throw new Error(r.error);
      setRecipients((prev) => [...prev, r.recipient!]);
      setNewName('');
      setNewEmail('');
      toast.success('E-mail cadastrado');
    } catch (e: unknown) {
      toast.error('Falha ao cadastrar', {
        description: e instanceof Error ? e.message : 'Erro desconhecido',
      });
      console.error('[email-recipients:create]', e);
    } finally {
      setAdding(false);
    }
  };

  const handleToggle = async (id: string, active: boolean) => {
    setBusyId(id);
    try {
      const { error } = await supabase.functions.invoke('email-recipients', {
        body: { action: 'update', id, active },
      });
      if (error) throw error;
      setRecipients((prev) => prev.map((r) => (r.id === id ? { ...r, active } : r)));
    } catch (e: unknown) {
      toast.error('Falha ao atualizar', { description: e instanceof Error ? e.message : undefined });
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (id: string) => {
    setBusyId(id);
    try {
      const { error } = await supabase.functions.invoke('email-recipients', {
        body: { action: 'delete', id },
      });
      if (error) throw error;
      setRecipients((prev) => prev.filter((r) => r.id !== id));
      toast.success('E-mail removido');
    } catch (e: unknown) {
      toast.error('Falha ao remover', { description: e instanceof Error ? e.message : undefined });
    } finally {
      setBusyId(null);
    }
  };

  const handleTest = async () => {
    setTesting(true);
    try {
      const { data, error } = await supabase.functions.invoke('send-bg-email', {
        body: { test: true, bgDate: new Date().toLocaleDateString('pt-BR') },
      });
      if (error) throw error;
      const r = data as { sent?: number; failed?: number; skipped?: boolean; reason?: string; error?: string };
      if (r?.error) throw new Error(r.error);
      if (r?.skipped) {
        toast.warning('Nada enviado', { description: r.reason ?? 'Sem e-mails ativos.' });
      } else if ((r?.sent ?? 0) > 0) {
        toast.success(`E-mail de teste enviado para ${r.sent} destinatário(s)`, {
          description: r.failed ? `${r.failed} falharam — verifique o endereço.` : 'Confira sua caixa de entrada.',
        });
      } else {
        toast.error('Falha no envio de teste', { description: 'Veja os logs da função send-bg-email.' });
      }
    } catch (e: unknown) {
      toast.error('Falha no envio de teste', { description: e instanceof Error ? e.message : undefined });
    } finally {
      setTesting(false);
    }
  };

  return (
    <div className="rounded-lg border border-border/60 p-4 space-y-3">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Mail className="w-4 h-4 text-muted-foreground" />
          <p className="text-sm font-medium">E-mail</p>
        </div>
        {providerLabel(provider) && (
          <span className="text-[10px] rounded-full bg-muted px-2 py-0.5 text-muted-foreground">
            via {providerLabel(provider)}
          </span>
        )}
      </div>

      {!provider && (
        <div className="flex gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2">
          <AlertTriangle className="w-4 h-4 shrink-0 text-amber-500 mt-0.5" />
          <p className="text-xs text-amber-600 dark:text-amber-400 leading-relaxed">
            Envio por e-mail ainda não configurado. Adicione os secrets <code>RESEND_API_KEY</code> (ou
            <code> GMAIL_CLIENT_ID</code>, <code>GMAIL_CLIENT_SECRET</code>, <code>GMAIL_REFRESH_TOKEN</code>) no
            projeto Supabase para os e-mails começarem a sair.
          </p>
        </div>
      )}

      <p className="text-xs text-muted-foreground">
        O PDF do BG é enviado como anexo, junto com o WhatsApp.
      </p>

      <div className="grid grid-cols-[1fr_1.4fr_auto] gap-2">
        <Input
          placeholder="Nome"
          value={newName}
          onChange={(e) => setNewName(e.target.value)}
          maxLength={100}
        />
        <Input
          placeholder="seuemail@gmail.com"
          value={newEmail}
          onChange={(e) => setNewEmail(e.target.value)}
          inputMode="email"
          autoCapitalize="none"
          maxLength={254}
        />
        <Button onClick={handleAdd} disabled={adding} size="sm">
          {adding ? <Loader2 className="w-4 h-4 animate-spin" /> : <Plus className="w-4 h-4" />}
        </Button>
      </div>

      <div className="space-y-2 pt-2 border-t border-border/40">
        {loading ? (
          <div className="flex justify-center py-4">
            <Loader2 className="w-4 h-4 animate-spin text-muted-foreground" />
          </div>
        ) : recipients.length === 0 ? (
          <p className="text-xs text-muted-foreground italic text-center py-2">
            Nenhum e-mail cadastrado.
          </p>
        ) : (
          recipients.map((r) => (
            <div
              key={r.id}
              className="flex items-center justify-between gap-2 rounded-md border border-border/40 px-3 py-2"
            >
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium truncate">{r.name}</p>
                <p className="text-xs text-muted-foreground truncate">{r.email}</p>
              </div>
              <Switch
                checked={r.active}
                disabled={busyId === r.id}
                onCheckedChange={(v) => handleToggle(r.id, v)}
              />
              <Button
                variant="ghost"
                size="icon"
                className="h-8 w-8 text-destructive hover:text-destructive"
                disabled={busyId === r.id}
                onClick={() => handleDelete(r.id)}
              >
                {busyId === r.id ? <Loader2 className="w-4 h-4 animate-spin" /> : <Trash2 className="w-4 h-4" />}
              </Button>
            </div>
          ))
        )}
      </div>

      <Button
        variant="outline"
        size="sm"
        className="w-full"
        onClick={handleTest}
        disabled={testing || recipients.length === 0 || !provider}
      >
        {testing ? <Loader2 className="w-4 h-4 mr-2 animate-spin" /> : <Send className="w-4 h-4 mr-2" />}
        Enviar e-mail de teste
      </Button>
    </div>
  );
}
