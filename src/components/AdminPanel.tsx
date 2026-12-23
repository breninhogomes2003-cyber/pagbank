import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  Check,
  Copy,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  Loader2,
  Lock,
  LogOut,
  MessageCircle,
  RefreshCw,
  Search,
  Trash2,
} from 'lucide-react';
import { PagBankLogo } from './PagBankLogo';

type LeadStatus = 'pendente' | 'enviado' | 'concluido';

interface WhatsappLead {
  id: string;
  phoneFormatted: string;
  phoneDigits: string;
  channel: string;
  status: LeadStatus;
  createdAt: string;
  updatedAt?: string;
}

const STATUS_LABELS: Record<LeadStatus, string> = {
  pendente: 'Pendente',
  enviado: 'Enviado',
  concluido: 'Concluído',
};

const STATUS_OPTIONS: LeadStatus[] = ['pendente', 'enviado', 'concluido'];

function formatDateTime(iso: string): string {
  if (!iso) return '—';
  try {
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return '—';
    return new Intl.DateTimeFormat('pt-BR', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    }).format(date);
  } catch {
    return '—';
  }
}

function buildWhatsappUrl(digits: string): string {
  const message =
    'Olá! Conforme solicitado na página do PagBank, segue o link para baixar o novo aplicativo e evitar impactos nas suas vendas.';
  return `https://wa.me/55${digits}?text=${encodeURIComponent(message)}`;
}

export function AdminPanel() {
  const [checkingStatus, setCheckingStatus] = useState(true);
  const [needsSetup, setNeedsSetup] = useState(false);

  // Session token held strictly in memory (never stored in localStorage/sessionStorage)
  const [token, setToken] = useState<string | null>(null);
  const [currentLogin, setCurrentLogin] = useState('');

  const [loginInput, setLoginInput] = useState('');
  const [passwordInput, setPasswordInput] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [submittingAuth, setSubmittingAuth] = useState(false);
  const [authError, setAuthError] = useState('');

  const [leads, setLeads] = useState<WhatsappLead[]>([]);
  const [loadingLeads, setLoadingLeads] = useState(false);
  const [loadError, setLoadError] = useState('');

  const [searchTerm, setSearchTerm] = useState('');
  const [statusFilter, setStatusFilter] = useState<'todos' | LeadStatus>('todos');
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [updatingId, setUpdatingId] = useState<string | null>(null);

  const checkAdminStatus = useCallback(async () => {
    setCheckingStatus(true);
    try {
      const response = await fetch('/api/admin/status');
      const data = (await response.json().catch(() => ({}))) as {
        needsSetup?: boolean;
      };
      setNeedsSetup(Boolean(data.needsSetup));
    } catch {
      setAuthError('Não foi possível conectar ao servidor.');
    } finally {
      setCheckingStatus(false);
    }
  }, []);

  useEffect(() => {
    void checkAdminStatus();
  }, [checkAdminStatus]);

  const fetchLeads = useCallback(
    async (silent = false) => {
      if (!token) return;
      if (!silent) {
        setLoadingLeads(true);
      }
      setLoadError('');

      try {
        const response = await fetch('/api/admin/leads', {
          headers: {
            Authorization: `Bearer ${token}`,
          },
        });

        if (response.status === 401) {
          setToken(null);
          setCurrentLogin('');
          setLeads([]);
          setAuthError('Sua sessão expirou. Faça login novamente.');
          return;
        }

        if (!response.ok) {
          setLoadError('Não foi possível carregar os registros.');
          return;
        }

        const data = (await response.json().catch(() => ({}))) as {
          leads?: WhatsappLead[];
        };
        setLeads(Array.isArray(data.leads) ? data.leads : []);
      } catch {
        setLoadError('Erro de conexão ao carregar os registros.');
      } finally {
        setLoadingLeads(false);
      }
    },
    [token]
  );

  useEffect(() => {
    if (!token) return;
    void fetchLeads(false);
    const interval = window.setInterval(() => {
      void fetchLeads(true);
    }, 15000);
    return () => window.clearInterval(interval);
  }, [token, fetchLeads]);

  const counts = useMemo(() => {
    const result = { total: leads.length, pendente: 0, enviado: 0, concluido: 0 };
    for (const lead of leads) {
      result[lead.status] += 1;
    }
    return result;
  }, [leads]);

  const filteredLeads = useMemo(() => {
    const term = searchTerm.trim().toLowerCase();
    const digitsTerm = term.replace(/\D/g, '');
    return leads.filter((lead) => {
      if (statusFilter !== 'todos' && lead.status !== statusFilter) {
        return false;
      }
      if (!term) return true;
      return (
        lead.phoneFormatted.toLowerCase().includes(term) ||
        (digitsTerm.length > 0 && lead.phoneDigits.includes(digitsTerm))
      );
    });
  }, [leads, searchTerm, statusFilter]);

  const handleAuthSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmedLogin = loginInput.trim();
    if (!trimmedLogin || !passwordInput) {
      setAuthError('Preencha o login e a senha.');
      return;
    }

    setSubmittingAuth(true);
    setAuthError('');
    const endpoint = needsSetup ? '/api/admin/setup' : '/api/admin/login';

    try {
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ login: trimmedLogin, password: passwordInput }),
      });

      const payload = (await response.json().catch(() => ({}))) as {
        token?: string;
        login?: string;
        error?: string;
        needsSetup?: boolean;
      };

      if (!response.ok || !payload.token) {
        if (payload.needsSetup) {
          setNeedsSetup(true);
        }
        setAuthError(payload.error || 'Login ou senha inválidos.');
        return;
      }

      setNeedsSetup(false);
      setToken(payload.token);
      setCurrentLogin(payload.login || trimmedLogin);
      setPasswordInput('');
    } catch {
      setAuthError('Erro de conexão com o servidor. Tente novamente.');
    } finally {
      setSubmittingAuth(false);
    }
  };

  const handleLogout = async () => {
    if (token) {
      try {
        await fetch('/api/admin/logout', {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}` },
        });
      } catch {
        // Ignore logout network errors while clearing local memory state
      }
    }
    setToken(null);
    setCurrentLogin('');
    setLeads([]);
    setLoginInput('');
    setPasswordInput('');
    setAuthError('');
  };

  const handleStatusChange = async (lead: WhatsappLead, nextStatus: LeadStatus) => {
    if (!token || lead.status === nextStatus) return;
    setUpdatingId(lead.id);
    try {
      const response = await fetch(`/api/admin/leads/${encodeURIComponent(lead.id)}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ status: nextStatus }),
      });

      if (response.status === 401) {
        setToken(null);
        setAuthError('Sessão expirada. Faça login novamente.');
        return;
      }

      if (response.ok) {
        const data = (await response.json().catch(() => ({}))) as {
          lead?: WhatsappLead;
        };
        if (data.lead) {
          setLeads((prev) => prev.map((item) => (item.id === lead.id ? data.lead! : item)));
        }
      }
    } finally {
      setUpdatingId(null);
    }
  };

  const handleDelete = async (leadId: string) => {
    if (!token) return;
    setUpdatingId(leadId);
    try {
      const response = await fetch(`/api/admin/leads/${encodeURIComponent(leadId)}`, {
        method: 'DELETE',
        headers: {
          Authorization: `Bearer ${token}`,
        },
      });

      if (response.status === 401) {
        setToken(null);
        setAuthError('Sessão expirada. Faça login novamente.');
        return;
      }

      if (response.ok) {
        setLeads((prev) => prev.filter((item) => item.id !== leadId));
        setConfirmDeleteId(null);
      }
    } finally {
      setUpdatingId(null);
    }
  };

  const handleCopy = async (lead: WhatsappLead) => {
    try {
      await navigator.clipboard.writeText(lead.phoneFormatted);
      setCopiedId(lead.id);
      window.setTimeout(() => {
        setCopiedId((prev) => (prev === lead.id ? null : prev));
      }, 1800);
    } catch {
      setCopiedId(null);
    }
  };

  const handleExportCsv = () => {
    const header = ['Telefone', 'Digitos', 'Canal', 'Status', 'Data'];
    const rows = filteredLeads.map((lead) => [
      `"${lead.phoneFormatted}"`,
      `"${lead.phoneDigits}"`,
      `"${lead.channel}"`,
      `"${STATUS_LABELS[lead.status]}"`,
      `"${formatDateTime(lead.createdAt)}"`,
    ]);
    const csv = [header.join(';'), ...rows.map((r) => r.join(';'))].join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'leads-whatsapp-pagbank.csv';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  const goHome = (event: React.MouseEvent<HTMLAnchorElement>) => {
    event.preventDefault();
    window.history.pushState({}, '', '/');
    window.dispatchEvent(new PopStateEvent('popstate'));
  };

  if (checkingStatus) {
    return (
      <div className="min-h-screen bg-[#f7f8f9] flex items-center justify-center p-6">
        <div className="flex items-center gap-3 text-[#45484e] text-sm">
          <Loader2 className="w-5 h-5 animate-spin text-[#1bb99a]" aria-hidden="true" />
          <span>Carregando painel...</span>
        </div>
      </div>
    );
  }

  if (!token) {
    return (
      <div className="min-h-screen bg-[#f7f8f9] flex flex-col">
        <header className="w-full h-[72px] bg-white border-b border-[#e7e7e7]">
          <div className="max-w-[1200px] h-full mx-auto px-6 flex items-center justify-between">
            <PagBankLogo />
            <a
              href="/"
              onClick={goHome}
              className="text-sm text-[#6c7075] hover:text-[#2b2e33] inline-flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0"
            >
              <ArrowLeft className="w-4 h-4" aria-hidden="true" />
              <span>Voltar ao site</span>
            </a>
          </div>
        </header>

        <main className="flex-1 flex items-center justify-center p-6">
          <div className="w-full max-w-[420px] bg-white border border-[#e3e5e8] rounded-[4px] p-8">
            <div className="w-11 h-11 rounded-full bg-[#e8f7f3] text-[#15a185] flex items-center justify-center mb-5">
              <Lock className="w-5 h-5" aria-hidden="true" />
            </div>
            <h1 className="text-[22px] font-semibold text-[#22252a] tracking-[-0.015em] mb-2">
              {needsSetup ? 'Configurar administrador' : 'Painel administrativo'}
            </h1>
            <p className="text-[14.5px] text-[#6c7075] leading-relaxed mb-6">
              {needsSetup
                ? 'Primeiro acesso: defina o login e a senha do administrador para proteger os números recebidos.'
                : 'Entre com seu login e senha de administrador para visualizar os números de WhatsApp enviados.'}
            </p>

            {authError && (
              <div
                role="alert"
                className="mb-4 px-3.5 py-2.5 bg-[#fdf2f2] border border-[#f2c8c8] rounded-[2px] text-[13.5px] leading-snug text-[#b42318]"
              >
                {authError}
              </div>
            )}

            <form onSubmit={(event) => void handleAuthSubmit(event)} noValidate className="space-y-4">
              <div>
                <label htmlFor="admin-login" className="block text-[13.5px] font-medium text-[#34373c] mb-1.5">
                  Login
                </label>
                <input
                  id="admin-login"
                  type="text"
                  autoComplete="username"
                  value={loginInput}
                  onChange={(e) => {
                    setLoginInput(e.target.value);
                    if (authError) setAuthError('');
                  }}
                  disabled={submittingAuth}
                  placeholder="Digite seu login"
                  className="w-full h-[46px] px-3.5 bg-white border border-[#c4c8cc] rounded-[2px] text-[15px] text-[#22252a] placeholder:text-[#8c9197] focus:outline-none focus:border-[#1bb99a] focus:ring-2 focus:ring-[#1bb99a]/20"
                />
              </div>

              <div>
                <label htmlFor="admin-password" className="block text-[13.5px] font-medium text-[#34373c] mb-1.5">
                  Senha
                </label>
                <div className="relative">
                  <input
                    id="admin-password"
                    type={showPassword ? 'text' : 'password'}
                    autoComplete={needsSetup ? 'new-password' : 'current-password'}
                    value={passwordInput}
                    onChange={(e) => {
                      setPasswordInput(e.target.value);
                      if (authError) setAuthError('');
                    }}
                    disabled={submittingAuth}
                    placeholder={needsSetup ? 'Crie sua senha (mín. 6 caracteres)' : 'Digite sua senha'}
                    className="w-full h-[46px] pl-3.5 pr-11 bg-white border border-[#c4c8cc] rounded-[2px] text-[15px] text-[#22252a] placeholder:text-[#8c9197] focus:outline-none focus:border-[#1bb99a] focus:ring-2 focus:ring-[#1bb99a]/20"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((prev) => !prev)}
                    aria-label={showPassword ? 'Ocultar senha' : 'Mostrar senha'}
                    className="absolute right-2 top-1/2 -translate-y-1/2 w-8 h-8 flex items-center justify-center text-[#6c7075] hover:text-[#22252a] cursor-pointer"
                  >
                    {showPassword ? (
                      <EyeOff className="w-4 h-4" aria-hidden="true" />
                    ) : (
                      <Eye className="w-4 h-4" aria-hidden="true" />
                    )}
                  </button>
                </div>
              </div>

              <button
                type="submit"
                disabled={submittingAuth}
                className="w-full h-[46px] px-5 bg-[#1bb99a] hover:bg-[#15a185] disabled:opacity-75 text-white text-[15px] font-medium rounded-[2px] transition-colors cursor-pointer inline-flex items-center justify-center gap-2 focus:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-[#1bb99a]"
              >
                {submittingAuth ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                    <span>{needsSetup ? 'Salvando...' : 'Entrando...'}</span>
                  </>
                ) : (
                  <span>{needsSetup ? 'Salvar e entrar' : 'Entrar'}</span>
                )}
              </button>
            </form>
          </div>
        </main>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#f7f8f9] text-[#2f3237] flex flex-col">
      {/* Admin Header */}
      <header className="w-full h-[72px] bg-white border-b border-[#e7e7e7] shrink-0">
        <div className="max-w-[1200px] h-full mx-auto px-6 flex items-center justify-between gap-6">
          <div className="flex items-center gap-4 min-w-0">
            <PagBankLogo />
            <span className="hidden sm:inline text-[#d0d4d9]" aria-hidden="true">
              |
            </span>
            <span className="hidden sm:inline text-[14px] font-medium text-[#45484e] whitespace-nowrap">
              Painel WhatsApp
            </span>
          </div>

          <div className="flex items-center gap-5 shrink-0">
            <a
              href="/"
              onClick={goHome}
              className="text-[13.5px] text-[#6c7075] hover:text-[#22252a] transition-colors whitespace-nowrap"
            >
              Ver página
            </a>
            <button
              type="button"
              onClick={() => void handleLogout()}
              className="h-[36px] px-3.5 border border-[#d4d8dd] hover:bg-[#f2f4f6] text-[#34373c] text-[13.5px] font-medium rounded-[2px] transition-colors cursor-pointer inline-flex items-center gap-1.5 whitespace-nowrap"
            >
              <LogOut className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Sair</span>
            </button>
          </div>
        </div>
      </header>

      <main className="flex-1 max-w-[1200px] w-full mx-auto px-6 py-8">
        {/* Heading + Actions */}
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 mb-6">
          <div>
            <h1 className="text-[24px] sm:text-[26px] font-semibold text-[#22252a] tracking-[-0.02em]">
              Números recebidos
            </h1>
            <p className="text-[14px] text-[#6c7075] mt-1">
              Conectado como {currentLogin || 'administrador'}
            </p>
          </div>

          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={() => void fetchLeads(false)}
              disabled={loadingLeads}
              className="h-[40px] px-3.5 bg-white border border-[#d0d4d9] hover:bg-[#f2f4f6] disabled:opacity-60 text-[#34373c] text-[14px] font-medium rounded-[2px] transition-colors cursor-pointer inline-flex items-center justify-center gap-2 whitespace-nowrap shrink-0"
            >
              <RefreshCw
                className={`w-4 h-4 ${loadingLeads ? 'animate-spin' : ''}`}
                aria-hidden="true"
              />
              <span>Atualizar</span>
            </button>

            <button
              type="button"
              onClick={handleExportCsv}
              disabled={filteredLeads.length === 0}
              className="h-[40px] px-4 bg-[#1bb99a] hover:bg-[#15a185] disabled:opacity-50 text-white text-[14px] font-medium rounded-[2px] transition-colors cursor-pointer inline-flex items-center justify-center gap-2 whitespace-nowrap shrink-0"
            >
              <Download className="w-4 h-4" aria-hidden="true" />
              <span>Exportar CSV</span>
            </button>
          </div>
        </div>

        {/* KPI Row */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 mb-6">
          <div className="bg-white border border-[#e3e5e8] rounded-[2px] p-4">
            <div className="text-[12.5px] text-[#6c7075] mb-1">Total recebidos</div>
            <div className="text-[26px] font-semibold text-[#22252a] tabular-nums leading-tight">
              {counts.total}
            </div>
          </div>
          <div className="bg-white border border-[#e3e5e8] rounded-[2px] p-4">
            <div className="text-[12.5px] text-[#6c7075] mb-1">Pendentes</div>
            <div className="text-[26px] font-semibold text-[#9a6b00] tabular-nums leading-tight">
              {counts.pendente}
            </div>
          </div>
          <div className="bg-white border border-[#e3e5e8] rounded-[2px] p-4">
            <div className="text-[12.5px] text-[#6c7075] mb-1">Enviados</div>
            <div className="text-[26px] font-semibold text-[#1570ef] tabular-nums leading-tight">
              {counts.enviado}
            </div>
          </div>
          <div className="bg-white border border-[#e3e5e8] rounded-[2px] p-4">
            <div className="text-[12.5px] text-[#6c7075] mb-1">Concluídos</div>
            <div className="text-[26px] font-semibold text-[#15803d] tabular-nums leading-tight">
              {counts.concluido}
            </div>
          </div>
        </div>

        {/* Filters & Table */}
        <div className="bg-white border border-[#e3e5e8] rounded-[2px]">
          <div className="p-4 border-b border-[#e7e7e7] flex flex-col md:flex-row md:items-center justify-between gap-4">
            <div className="relative w-full md:max-w-[320px]">
              <Search
                className="w-4 h-4 text-[#8c9197] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
                aria-hidden="true"
              />
              <input
                type="search"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                placeholder="Buscar por número..."
                aria-label="Buscar por número de WhatsApp"
                className="w-full h-[38px] pl-9 pr-3 border border-[#d0d4d9] rounded-[2px] text-[14px] text-[#22252a] placeholder:text-[#8c9197] focus:outline-none focus:border-[#1bb99a] focus:ring-2 focus:ring-[#1bb99a]/20"
              />
            </div>

            <div className="flex items-center gap-1 p-1 bg-[#f2f4f6] rounded-[4px] overflow-x-auto">
              {(['todos', ...STATUS_OPTIONS] as const).map((option) => (
                <button
                  key={option}
                  type="button"
                  onClick={() => setStatusFilter(option)}
                  className={`px-3 py-1.5 text-[13px] font-medium rounded-[2px] transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                    statusFilter === option
                      ? 'bg-white text-[#22252a] shadow-xs'
                      : 'text-[#6c7075] hover:text-[#22252a]'
                  }`}
                >
                  {option === 'todos' ? 'Todos' : STATUS_LABELS[option]}
                </button>
              ))}
            </div>
          </div>

          {loadError && (
            <div role="alert" className="m-4 px-4 py-3 bg-[#fdf2f2] border border-[#f2c8c8] text-[#b42318] text-sm rounded-[2px]">
              {loadError}
            </div>
          )}

          {loadingLeads && leads.length === 0 ? (
            <div className="py-16 flex flex-col items-center justify-center gap-2 text-[#6c7075] text-sm">
              <Loader2 className="w-5 h-5 animate-spin text-[#1bb99a]" aria-hidden="true" />
              <span>Carregando números enviados...</span>
            </div>
          ) : filteredLeads.length === 0 ? (
            <div className="py-16 px-6 text-center">
              <MessageCircle className="w-7 h-7 text-[#b9bec3] mx-auto mb-2.5" aria-hidden="true" />
              <p className="text-[15px] font-medium text-[#34373c]">
                {leads.length === 0
                  ? 'Nenhum número recebido ainda'
                  : 'Nenhum resultado para o filtro atual'}
              </p>
              <p className="text-[13.5px] text-[#6c7075] mt-1">
                {leads.length === 0
                  ? 'Quando alguém enviar o WhatsApp na página principal, ele aparecerá aqui.'
                  : 'Tente limpar a busca ou selecionar outro status.'}
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-[#e7e7e7] text-[12.5px] font-medium text-[#6c7075]">
                    <th className="py-3 px-4">WhatsApp</th>
                    <th className="py-3 px-4">Recebido em</th>
                    <th className="py-3 px-4">Status</th>
                    <th className="py-3 px-4 text-right">Ações</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#eef0f2] text-[14px]">
                  {filteredLeads.map((lead) => (
                    <tr key={lead.id} className="hover:bg-[#fafbfc] transition-colors">
                      <td className="py-3.5 px-4 font-medium text-[#22252a] tabular-nums whitespace-nowrap">
                        {lead.phoneFormatted}
                      </td>
                      <td className="py-3.5 px-4 text-[#6c7075] tabular-nums whitespace-nowrap">
                        {formatDateTime(lead.createdAt)}
                      </td>
                      <td className="py-3.5 px-4 whitespace-nowrap">
                        <label htmlFor={`status-${lead.id}`} className="sr-only">
                          Status de {lead.phoneFormatted}
                        </label>
                        <select
                          id={`status-${lead.id}`}
                          value={lead.status}
                          disabled={updatingId === lead.id}
                          onChange={(e) =>
                            void handleStatusChange(lead, e.target.value as LeadStatus)
                          }
                          className="h-[34px] px-2.5 bg-white border border-[#d0d4d9] rounded-[2px] text-[13px] text-[#2f3237] focus:outline-none focus:border-[#1bb99a] cursor-pointer disabled:opacity-60"
                        >
                          {STATUS_OPTIONS.map((opt) => (
                            <option key={opt} value={opt}>
                              {STATUS_LABELS[opt]}
                            </option>
                          ))}
                        </select>
                      </td>
                      <td className="py-3.5 px-4">
                        <div className="flex items-center justify-end gap-2 whitespace-nowrap">
                          <a
                            href={buildWhatsappUrl(lead.phoneDigits)}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="h-[34px] px-3 bg-[#1bb99a] hover:bg-[#15a185] text-white text-[13px] font-medium rounded-[2px] inline-flex items-center gap-1.5 transition-colors"
                          >
                            <MessageCircle className="w-3.5 h-3.5" aria-hidden="true" />
                            <span>Chamar</span>
                            <ExternalLink className="w-3 h-3 opacity-80" aria-hidden="true" />
                          </a>

                          <button
                            type="button"
                            onClick={() => void handleCopy(lead)}
                            title="Copiar número"
                            className="h-[34px] px-2.5 border border-[#d0d4d9] hover:bg-[#f2f4f6] text-[#45484e] rounded-[2px] inline-flex items-center gap-1 text-[13px] transition-colors cursor-pointer"
                          >
                            {copiedId === lead.id ? (
                              <>
                                <Check className="w-3.5 h-3.5 text-[#15803d]" aria-hidden="true" />
                                <span className="text-[#15803d]">Copiado</span>
                              </>
                            ) : (
                              <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                            )}
                          </button>

                          {confirmDeleteId === lead.id ? (
                            <div className="inline-flex items-center gap-1.5">
                              <button
                                type="button"
                                disabled={updatingId === lead.id}
                                onClick={() => void handleDelete(lead.id)}
                                className="h-[34px] px-2.5 bg-[#c0392b] hover:bg-[#a93226] text-white text-[12.5px] font-medium rounded-[2px] cursor-pointer disabled:opacity-60"
                              >
                                Confirmar
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteId(null)}
                                className="h-[34px] px-2.5 border border-[#d0d4d9] hover:bg-[#f2f4f6] text-[#45484e] text-[12.5px] rounded-[2px] cursor-pointer"
                              >
                                Cancelar
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteId(lead.id)}
                              title="Excluir registro"
                              className="h-[34px] px-2.5 border border-[#d0d4d9] hover:border-[#e6b3b3] hover:bg-[#fdf2f2] text-[#6c7075] hover:text-[#b42318] rounded-[2px] inline-flex items-center transition-colors cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </main>
    </div>
  );
}
