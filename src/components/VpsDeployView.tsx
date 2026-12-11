import { useState } from 'react';
import { Check, Copy } from 'lucide-react';
import { CollapsibleSection } from './CollapsibleSection.tsx';

interface VpsDeployViewProps {
  currentCallbackUrl: string;
  isConfigured: boolean;
  isConnected: boolean;
}

export function VpsDeployView({
  currentCallbackUrl,
  isConfigured,
  isConnected,
}: VpsDeployViewProps) {
  const [vpsIp, setVpsIp] = useState('13.232.104.22');
  const [customDomain, setCustomDomain] = useState('');
  const [clientId, setClientId] = useState('FZ12345');
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [openSections, setOpenSections] = useState({
    intro: true,
    params: true,
    caddy: true,
    env: true,
    systemd: true,
    checklist: true,
  });

  const toggleSection = (key: keyof typeof openSections) => {
    setOpenSections((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const nipHost = `${vpsIp.trim().replace(/\./g, '-') || '13-232-104-22'}.nip.io`;
  const effectiveHost = customDomain.trim() || nipHost;
  const vpsCallbackUrl = `https://${effectiveHost}/auth/callback`;

  const caddyConfig = `${effectiveHost} {
    # Allow Flattrade OAuth redirect callback without basic auth prompt
    @not_callback {
        not path /auth/callback*
    }
    basic_auth @not_callback {
        trader $2a$14$REPLACE_WITH_OUTPUT_OF_CADDY_HASH_PASSWORD
    }
    reverse_proxy 127.0.0.1:3000
}`;

  const envConfig = `APP_URL="https://${effectiveHost}"
FT_USER_ID="${clientId.trim() || 'FZ12345'}"
FT_API_KEY="your_flattrade_api_key"
FT_API_SECRET="your_flattrade_api_secret"
NODE_ENV="production"
PORT="3000"`;

  const systemdUnit = `[Unit]
Description=KitePulse Read-Only Flattrade Options Data Terminal
After=network.target

[Service]
User=ubuntu
WorkingDirectory=/home/ubuntu/kitepulse
EnvironmentFile=/home/ubuntu/kitepulse/.env
ExecStart=/usr/bin/npx tsx server.ts
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target`;

  const copyBlock = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      setTimeout(() => setCopiedId((prev) => (prev === id ? null : prev)), 2000);
    } catch {
      // Ignore clipboard permission errors
    }
  };

  return (
    <div className="space-y-4 max-w-5xl">
      {/* Intro Banner */}
      <CollapsibleSection
        title="Flattrade API v2 Static IP & Self-Hosted Deployment"
        summary={
          isConnected
            ? 'Flattrade Session Active'
            : isConfigured
              ? 'Secrets Configured · Read-Only'
              : 'Read-Only Mode · Static IP Guide'
        }
        open={openSections.intro}
        onToggle={() => toggleSection('intro')}
        bodyClassName="p-4 sm:p-5"
      >
        <p className="text-xs sm:text-sm text-slate-600 dark:text-slate-400 max-w-3xl leading-relaxed">
          Even for strictly read-only market data (zero order placement), Flattrade API v2 requires
          token generation calls to originate from the Primary Static IPv4 registered on{' '}
          <span className="font-mono text-slate-900 dark:text-slate-200">wall.flattrade.in</span>.
          Deploy this Node.js terminal on a Mumbai VPS (AWS Lightsail, DigitalOcean Bangalore, or Vultr)
          for ~3ms exchange latency and permanent Static IP compliance.
        </p>
      </CollapsibleSection>

      {/* Live Configurator Inputs */}
      <CollapsibleSection
        title="01. Configure Static IP Parameters"
        summary={`${effectiveHost} · UCC ${clientId.trim() || 'FZ12345'}`}
        open={openSections.params}
        onToggle={() => toggleSection('params')}
        bodyClassName="p-4 sm:p-5"
      >
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <label className="block">
            <span className="text-xs font-medium text-slate-600 dark:text-slate-300">
              Mumbai VPS Static IPv4
            </span>
            <input
              type="text"
              value={vpsIp}
              onChange={(e) => setVpsIp(e.target.value)}
              placeholder="13.232.104.22"
              className="mt-1.5 w-full px-3 py-2 text-xs font-mono bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-700 rounded-md text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-sky-500/50"
            />
          </label>

          <label className="block">
            <span className="text-xs font-medium text-slate-600 dark:text-slate-300">
              Custom Domain (optional)
            </span>
            <input
              type="text"
              value={customDomain}
              onChange={(e) => setCustomDomain(e.target.value)}
              placeholder="data.yourdomain.com"
              className="mt-1.5 w-full px-3 py-2 text-xs font-mono bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-700 rounded-md text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-sky-500/50"
            />
          </label>

          <label className="block">
            <span className="text-xs font-medium text-slate-600 dark:text-slate-300">
              Flattrade Client ID (UCC)
            </span>
            <input
              type="text"
              value={clientId}
              onChange={(e) => setClientId(e.target.value)}
              placeholder="FZ12345"
              className="mt-1.5 w-full px-3 py-2 text-xs font-mono bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-700 rounded-md text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-sky-500/50"
            />
          </label>
        </div>

        {/* Flattrade Wall Registration Summary */}
        <div className="mt-5 pt-4 border-t border-slate-200 dark:border-slate-800 grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
          <div>
            <div className="text-slate-500 dark:text-slate-400">
              VPS Redirect URL (for wall.flattrade.in → Pi)
            </div>
            <div className="mt-1 flex items-center justify-between gap-2 px-3 py-2 bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-800 rounded font-mono text-sky-700 dark:text-sky-300">
              <span className="truncate">{vpsCallbackUrl}</span>
              <button
                type="button"
                onClick={() => copyBlock('vps-cb', vpsCallbackUrl)}
                className="text-slate-500 hover:text-slate-900 dark:hover:text-slate-100 shrink-0"
                title="Copy VPS Redirect URL"
              >
                {copiedId === 'vps-cb' ? <Check className="w-3.5 h-3.5 text-emerald-500" /> : <Copy className="w-3.5 h-3.5" />}
              </button>
            </div>
          </div>

          <div>
            <div className="text-slate-500 dark:text-slate-400">
              Current Preview Redirect URL (AI Studio)
            </div>
            <div className="mt-1 flex items-center justify-between gap-2 px-3 py-2 bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-800 rounded font-mono text-slate-700 dark:text-slate-300">
              <span className="truncate">{currentCallbackUrl}</span>
              <button
                type="button"
                onClick={() => copyBlock('preview-cb', currentCallbackUrl)}
                className="text-slate-500 hover:text-slate-900 dark:hover:text-slate-100 shrink-0"
                title="Copy Preview Redirect URL"
              >
                {copiedId === 'preview-cb' ? <Check className="w-3.5 h-3.5 text-emerald-500" /> : <Copy className="w-3.5 h-3.5" />}
              </button>
            </div>
          </div>
        </div>
      </CollapsibleSection>

      {/* Generated Config Blocks */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 items-start">
        <CollapsibleSection
          title="02. /etc/caddy/Caddyfile"
          summary="Auto-HTTPS + Basic Auth"
          open={openSections.caddy}
          onToggle={() => toggleSection('caddy')}
          actions={
            <button
              type="button"
              onClick={() => copyBlock('caddy', caddyConfig)}
              className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-medium text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white transition-colors"
            >
              {copiedId === 'caddy' ? <Check className="w-3.5 h-3.5 text-emerald-500" /> : <Copy className="w-3.5 h-3.5" />}
              <span>{copiedId === 'caddy' ? 'Copied' : 'Copy'}</span>
            </button>
          }
        >
          <pre className="p-4 text-xs font-mono text-slate-700 dark:text-slate-300 bg-slate-50 dark:bg-[#0B0F17] overflow-x-auto leading-relaxed">
            {caddyConfig}
          </pre>
        </CollapsibleSection>

        <CollapsibleSection
          title="03. Production .env"
          summary="Server Secrets Only"
          open={openSections.env}
          onToggle={() => toggleSection('env')}
          actions={
            <button
              type="button"
              onClick={() => copyBlock('env', envConfig)}
              className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-medium text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white transition-colors"
            >
              {copiedId === 'env' ? <Check className="w-3.5 h-3.5 text-emerald-500" /> : <Copy className="w-3.5 h-3.5" />}
              <span>{copiedId === 'env' ? 'Copied' : 'Copy'}</span>
            </button>
          }
        >
          <pre className="p-4 text-xs font-mono text-slate-700 dark:text-slate-300 bg-slate-50 dark:bg-[#0B0F17] overflow-x-auto leading-relaxed">
            {envConfig}
          </pre>
        </CollapsibleSection>
      </div>

      {/* Systemd + Checklist */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 items-start">
        <CollapsibleSection
          title="04. systemd Service Unit"
          summary="Auto-restart daemon"
          open={openSections.systemd}
          onToggle={() => toggleSection('systemd')}
          actions={
            <button
              type="button"
              onClick={() => copyBlock('systemd', systemdUnit)}
              className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-medium text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white transition-colors"
            >
              {copiedId === 'systemd' ? <Check className="w-3.5 h-3.5 text-emerald-500" /> : <Copy className="w-3.5 h-3.5" />}
              <span>{copiedId === 'systemd' ? 'Copied' : 'Copy'}</span>
            </button>
          }
        >
          <pre className="p-4 text-xs font-mono text-slate-700 dark:text-slate-300 bg-slate-50 dark:bg-[#0B0F17] overflow-x-auto leading-relaxed">
            {systemdUnit}
          </pre>
        </CollapsibleSection>

        <CollapsibleSection
          title="05. Morning Routine & Safeguards"
          summary="5-step checklist"
          open={openSections.checklist}
          onToggle={() => toggleSection('checklist')}
          bodyClassName="p-4 sm:p-5"
        >
          <ol className="space-y-2.5 text-xs text-slate-600 dark:text-slate-300 leading-relaxed list-decimal list-inside">
            <li>
              Whitelist <span className="font-mono text-slate-900 dark:text-slate-100">{vpsIp}</span>{' '}
              as Primary Static IP in <span className="font-mono">wall.flattrade.in → Pi</span>.
            </li>
            <li>
              Lock firewall to ports <span className="font-mono">22, 80, 443</span> only via{' '}
              <span className="font-mono">ufw</span>; keep Node bound to localhost.
            </li>
            <li>
              Generate Caddy password hash via{' '}
              <span className="font-mono">caddy hash-password</span> before exposing HTTPS.
            </li>
            <li>
              After 6:00 AM IST daily, click <strong>Connect Flattrade</strong> to refresh the
              24-hour <span className="font-mono">jKey</span> session token.
            </li>
            <li>
              Zero trading risk: this server strictly allowlists read-only market data endpoints
              (<span className="font-mono">GetQuotes, GetOptionChain, TPSeries, SearchScrip</span>).
            </li>
          </ol>
        </CollapsibleSection>
      </div>
    </div>
  );
}
