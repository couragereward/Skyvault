import {
  AlertTriangle,
  CopyCheck,
  Download,
  Eye,
  FileText,
  Film,
  FolderInput,
  Image as ImageIcon,
  Music,
  Package,
  Pencil,
  RotateCcw,
  Search,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import type { PooledStatePayload } from '../../hooks/useWorkspace';
import {
  DRAWER_LABELS,
  PROVIDER_LABELS,
  formatBytes,
  formatDateTime,
  resolvePooledDisplayName,
} from '../../lib/constants';
import type {
  DrawerSlug,
  FileLocationProvider,
  PooledFileView,
  VaultFileRecord,
  WorkspacePayload,
} from '../../types/skyvault';
import type { NavSection } from '../AppShell';
import { ProviderLogo } from '../ProviderLogo';
import { StatusBadge } from '../StatusBadge';

interface DrawersViewProps {
  workspace: WorkspacePayload;
  pooledState: PooledStatePayload | null;
  openUploadInitially?: boolean;
  onConsumeUploadTrigger?: () => void;
  onNavigate?: (section: NavSection) => void;
  onUploadFile: (payload: {
    name: string;
    drawer_slug: DrawerSlug;
    provider: FileLocationProvider;
    cloud_account_id?: string | null;
    mime_type: string;
    content_base64?: string;
    size_bytes?: number;
  }) => Promise<unknown>;
  onUploadPooledChunked: (params: {
    file: File | null;
    fallbackName?: string;
    drawerSlug: DrawerSlug;
    onProgress?: (percent: number) => void;
  }) => Promise<unknown>;
  onDeletePooledFile: (fileId: string) => Promise<unknown>;
  onDownloadFile: (url: string, fallbackFileName: string) => Promise<void>;
  onMutateFile: (payload: {
    id: string;
    action: 'rename' | 'move' | 'trash' | 'restore';
    name?: string;
    drawer_slug?: DrawerSlug;
    remote_path?: string;
    confirm_only_copy?: boolean;
  }) => Promise<unknown>;
  onDeletePermanent: (payload: { id: string; confirm_only_copy: boolean }) => Promise<unknown>;
}

type ViewTab = DrawerSlug | 'all' | 'duplicates' | 'trash';

const DRAWER_ICONS: Record<DrawerSlug, typeof ImageIcon> = {
  photos: ImageIcon,
  videos: Film,
  music: Music,
  documents: FileText,
  other: Package,
};

export function DrawersView({
  workspace,
  pooledState,
  openUploadInitially,
  onConsumeUploadTrigger,
  onNavigate,
  onUploadFile,
  onUploadPooledChunked,
  onDeletePooledFile,
  onDownloadFile,
  onMutateFile,
  onDeletePermanent,
}: DrawersViewProps) {
  const [activeTab, setActiveTab] = useState<ViewTab>('all');
  const [search, setSearch] = useState('');
  const [providerFilter, setProviderFilter] = useState<string>('all');
  const [sortBy, setSortBy] = useState<'modified' | 'size' | 'name'>('modified');
  const [selectedFile, setSelectedFile] = useState<VaultFileRecord | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [moveDrawer, setMoveDrawer] = useState<DrawerSlug>('documents');
  const [feedback, setFeedback] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);
  const [safeguardPrompt, setSafeguardPrompt] = useState<{
    file: VaultFileRecord;
    mode: 'trash' | 'permanent';
  } | null>(null);

  const [uploadModalOpen, setUploadModalOpen] = useState(Boolean(openUploadInitially));
  const [uploadName, setUploadName] = useState('');
  const [uploadDrawer, setUploadDrawer] = useState<DrawerSlug>('documents');
  const [uploadDestination, setUploadDestination] = useState<'pooled' | 'sky_vault'>('pooled');
  const [uploadFileObj, setUploadFileObj] = useState<File | null>(null);
  const [uploadProgress, setUploadProgress] = useState<number | null>(null);
  const [poolFullError, setPoolFullError] = useState<string | null>(null);
  const [isBusy, setIsBusy] = useState(false);

  // Fix render-time setState: trigger modal inside useEffect
  useEffect(() => {
    if (openUploadInitially) {
      setUploadModalOpen(true);
      onConsumeUploadTrigger?.();
    }
  }, [openUploadInitially, onConsumeUploadTrigger]);

  const pooledFiles = useMemo(() => pooledState?.files ?? [], [pooledState?.files]);
  const activeVaultFiles = useMemo(
    () => workspace.files.filter((f) => !f.is_trashed),
    [workspace.files],
  );
  const trashedVaultFiles = useMemo(
    () => workspace.files.filter((f) => f.is_trashed),
    [workspace.files],
  );

  const duplicateChecksums = useMemo(() => {
    const counts = new Map<string, number>();
    for (const f of activeVaultFiles) {
      counts.set(f.sha256_checksum, (counts.get(f.sha256_checksum) ?? 0) + 1);
    }
    for (const pf of pooledFiles) {
      if (pf.checksumSha256) {
        counts.set(pf.checksumSha256, (counts.get(pf.checksumSha256) ?? 0) + 1);
      }
    }
    return new Set(Array.from(counts.entries()).filter(([, c]) => c > 1).map(([h]) => h));
  }, [activeVaultFiles, pooledFiles]);

  const drawerSummaries = useMemo(
    () =>
      workspace.drawers.map((d) => {
        const vaultItems = activeVaultFiles.filter((f) => f.drawer_slug === d.slug);
        const poolItems = pooledFiles.filter((f) => f.drawerSlug === d.slug);
        return {
          ...d,
          count: vaultItems.length + poolItems.length,
          bytes:
            vaultItems.reduce((s, f) => s + f.size_bytes, 0) +
            poolItems.reduce((s, f) => s + f.size, 0),
        };
      }),
    [workspace.drawers, activeVaultFiles, pooledFiles],
  );

  const filteredPooledFiles = useMemo(() => {
    if (activeTab === 'trash') return [] as PooledFileView[];
    return pooledFiles
      .filter((f) =>
        activeTab === 'duplicates'
          ? Boolean(f.checksumSha256 && duplicateChecksums.has(f.checksumSha256))
          : activeTab === 'all'
            ? true
            : f.drawerSlug === activeTab,
      )
      .filter((f) => providerFilter === 'all' || (f.preset ?? f.provider) === providerFilter)
      .filter((f) => {
        const q = search.trim().toLowerCase();
        if (!q) return true;
        return (
          f.name.toLowerCase().includes(q) ||
          f.accountLabel.toLowerCase().includes(q) ||
          (f.checksumSha256 ?? '').toLowerCase().includes(q)
        );
      })
      .sort((a, b) => {
        if (sortBy === 'size') return b.size - a.size;
        if (sortBy === 'name') return a.name.localeCompare(b.name);
        return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
      });
  }, [pooledFiles, activeTab, providerFilter, search, sortBy, duplicateChecksums]);

  const filteredVaultFiles = useMemo(() => {
    const source =
      activeTab === 'trash'
        ? trashedVaultFiles
        : activeTab === 'duplicates'
          ? activeVaultFiles.filter((f) => duplicateChecksums.has(f.sha256_checksum))
          : activeTab === 'all'
            ? activeVaultFiles
            : activeVaultFiles.filter((f) => f.drawer_slug === activeTab);

    return source
      .filter((f) => providerFilter === 'all' || f.provider === providerFilter)
      .filter((f) => {
        const q = search.trim().toLowerCase();
        if (!q) return true;
        return (
          f.name.toLowerCase().includes(q) ||
          f.remote_path.toLowerCase().includes(q) ||
          (f.account_label ?? '').toLowerCase().includes(q) ||
          f.sha256_checksum.toLowerCase().includes(q)
        );
      })
      .sort((a, b) => {
        if (sortBy === 'size') return b.size_bytes - a.size_bytes;
        if (sortBy === 'name') return a.name.localeCompare(b.name);
        return new Date(b.modified_at).getTime() - new Date(a.modified_at).getTime();
      });
  }, [activeVaultFiles, trashedVaultFiles, activeTab, providerFilter, search, sortBy, duplicateChecksums]);

  const availableFilterLocations = useMemo(() => {
    const map = new Map<string, string>();
    for (const pf of pooledFiles) {
      const id = pf.preset ?? pf.provider;
      map.set(id, resolvePooledDisplayName(pf.provider, pf.preset));
    }
    for (const f of workspace.files) {
      map.set(f.provider, PROVIDER_LABELS[f.provider]);
    }
    return Array.from(map.entries());
  }, [pooledFiles, workspace.files]);

  async function handleUploadSubmit(e: React.FormEvent) {
    e.preventDefault();
    setFeedback(null);
    setPoolFullError(null);
    const finalName = uploadName.trim() || uploadFileObj?.name || '';
    if (!finalName) {
      setFeedback({ tone: 'error', text: 'Provide a file or filename to upload.' });
      return;
    }

    setIsBusy(true);
    setUploadProgress(0);
    try {
      if (uploadDestination === 'pooled') {
        await onUploadPooledChunked({
          file: uploadFileObj,
          fallbackName: finalName,
          drawerSlug: uploadDrawer,
          onProgress: (pct) => setUploadProgress(pct),
        });
        setUploadModalOpen(false);
        setUploadName('');
        setUploadFileObj(null);
        setUploadProgress(null);
        setFeedback({
          tone: 'success',
          text: `Uploaded "${finalName}" via Unified Pooled Drive with SHA-256 verification.`,
        });
        return;
      }

      let contentBase64: string | undefined;
      if (uploadFileObj) {
        const buf = await uploadFileObj.arrayBuffer();
        const bytes = new Uint8Array(buf);
        let binary = '';
        for (let i = 0; i < bytes.length; i++) {
          binary += String.fromCharCode(bytes[i]);
        }
        contentBase64 = btoa(binary);
      }

      await onUploadFile({
        name: finalName,
        drawer_slug: uploadDrawer,
        provider: 'sky_vault',
        cloud_account_id: null,
        mime_type: uploadFileObj?.type || 'application/octet-stream',
        content_base64: contentBase64,
        size_bytes: uploadFileObj?.size ?? 2_450_000,
      });
      setUploadModalOpen(false);
      setUploadName('');
      setUploadFileObj(null);
      setUploadProgress(null);
      setFeedback({
        tone: 'success',
        text: `Uploaded "${finalName}" to My Sky Vault Native Storage with SHA-256 verification.`,
      });
    } catch (err) {
      const code = (err as Error & { code?: string }).code;
      const msg = err instanceof Error ? err.message : 'Upload failed';
      if (code === 'POOL_FULL' || msg.toLowerCase().includes('full') || msg.toLowerCase().includes('no active pooled')) {
        setPoolFullError(msg);
      } else {
        setFeedback({ tone: 'error', text: msg });
      }
      setUploadProgress(null);
    } finally {
      setIsBusy(false);
    }
  }

  async function handleDownloadWithAuth(url: string, fileName: string) {
    setFeedback(null);
    try {
      await onDownloadFile(url, fileName);
    } catch (err) {
      setFeedback({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Download failed',
      });
    }
  }

  async function handleTrashClick(file: VaultFileRecord) {
    setFeedback(null);
    if (file.replica_count <= 1) {
      setSafeguardPrompt({ file, mode: 'trash' });
      return;
    }
    try {
      await onMutateFile({ id: file.id, action: 'trash' });
      setSelectedFile(null);
      setFeedback({ tone: 'success', text: `Moved "${file.name}" to Trash.` });
    } catch (err) {
      setFeedback({ tone: 'error', text: err instanceof Error ? err.message : 'Unable to trash file' });
    }
  }

  const totalDisplayed = filteredPooledFiles.length + filteredVaultFiles.length;

  return (
    <div className="space-y-6">
      {/* Drawer Summary Cards */}
      <section className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
        {drawerSummaries.map((d) => {
          const Icon = DRAWER_ICONS[d.slug];
          const isSelected = activeTab === d.slug;
          return (
            <button
              key={d.slug}
              type="button"
              onClick={() => setActiveTab(isSelected ? 'all' : d.slug)}
              className={`text-left rounded-xl border p-4 transition-colors ${
                isSelected
                  ? 'border-[var(--sv-accent)] bg-[var(--sv-selected-bg)]'
                  : 'sv-card hover:bg-[var(--sv-surface-muted)]/60'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <Icon className="w-4 h-4 text-[var(--sv-accent-link)]" aria-hidden="true" />
                <span className="text-xs font-mono tabular-nums text-[var(--sv-text-secondary)]">
                  {d.count} files
                </span>
              </div>
              <div className="mt-2 text-sm font-semibold font-display text-[var(--sv-heading)]">
                {d.label}
              </div>
              <div className="text-xs tabular-nums text-[var(--sv-text-secondary)] mt-0.5">
                {formatBytes(d.bytes)}
              </div>
            </button>
          );
        })}
      </section>

      {feedback && (
        <div
          role="status"
          className={`rounded-lg border px-4 py-3 text-xs font-medium flex items-center justify-between gap-3 ${
            feedback.tone === 'success'
              ? 'border-[var(--sv-success-fill)]/30 bg-[var(--sv-success-bg)] text-[var(--sv-success)]'
              : 'border-[var(--sv-error-fill)]/30 bg-[var(--sv-error-bg)] text-[var(--sv-error)]'
          }`}
        >
          <span>{feedback.text}</span>
          <button type="button" onClick={() => setFeedback(null)} aria-label="Dismiss notification">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Toolbar: Tabs + Search + Filters + Upload */}
      <section className="sv-card rounded-xl p-4 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1.5 p-1 rounded-lg bg-[var(--sv-input-bg)] border border-[var(--sv-border)]">
            {(
              [
                { id: 'all', label: `All (${pooledFiles.length + activeVaultFiles.length})` },
                {
                  id: 'duplicates',
                  label: `Duplicates`,
                },
                { id: 'trash', label: `Trash (${trashedVaultFiles.length})` },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap ${
                  activeTab === tab.id
                    ? 'bg-[var(--sv-accent)] text-[var(--sv-accent-text)] font-semibold'
                    : 'text-[var(--sv-text-secondary)] hover:text-[var(--sv-text)]'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => {
              setPoolFullError(null);
              setUploadProgress(null);
              setUploadModalOpen(true);
            }}
            className="sv-primary-btn inline-flex items-center gap-2 px-4 py-2 rounded-lg text-xs font-semibold whitespace-nowrap"
          >
            <Upload className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Upload File</span>
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-12 gap-3">
          <div className="sm:col-span-6 relative">
            <Search
              className="w-4 h-4 text-[var(--sv-text-secondary)] absolute left-3 top-1/2 -translate-y-1/2"
              aria-hidden="true"
            />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search filename, account, folder path, or SHA-256..."
              aria-label="Search files"
              className="w-full pl-9 pr-3 py-2 rounded-lg border border-[var(--sv-border)] bg-[var(--sv-input-bg)] text-sm text-[var(--sv-text)] placeholder:text-[var(--sv-text-secondary)]"
            />
          </div>

          <div className="sm:col-span-3">
            <select
              value={providerFilter}
              onChange={(e) => setProviderFilter(e.target.value)}
              aria-label="Filter by storage provider"
              className="w-full px-3 py-2 rounded-lg border border-[var(--sv-border)] bg-[var(--sv-input-bg)] text-sm text-[var(--sv-text)]"
            >
              <option value="all">All Storage Locations</option>
              {availableFilterLocations.map(([id, label]) => (
                <option key={id} value={id}>
                  {label}
                </option>
              ))}
            </select>
          </div>

          <div className="sm:col-span-3">
            <select
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as 'modified' | 'size' | 'name')}
              aria-label="Sort files"
              className="w-full px-3 py-2 rounded-lg border border-[var(--sv-border)] bg-[var(--sv-input-bg)] text-sm text-[var(--sv-text)]"
            >
              <option value="modified">Sort: Recently Modified</option>
              <option value="size">Sort: Largest Size</option>
              <option value="name">Sort: Name (A–Z)</option>
            </select>
          </div>
        </div>

        {/* File Table */}
        {totalDisplayed === 0 ? (
          <div className="py-12 text-center space-y-2 border-t border-[var(--sv-border)]">
            <p className="text-sm font-medium text-[var(--sv-heading)]">No matching files found</p>
            <p className="text-xs text-[var(--sv-text-secondary)]">
              Try adjusting your search or drawer filter, or upload a file to route it across your connected storage pool.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto border-t border-[var(--sv-border)]">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-[var(--sv-border)] text-xs text-[var(--sv-text-secondary)]">
                  <th className="py-3 px-3 font-medium">Name & Drawer</th>
                  <th className="py-3 px-3 font-medium">Storage Account</th>
                  <th className="py-3 px-3 font-medium text-right">Size</th>
                  <th className="py-3 px-3 font-medium">Verification & Copies</th>
                  <th className="py-3 px-3 font-medium text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--sv-border)] text-sm">
                {filteredPooledFiles.map((file) => {
                  const isDup = Boolean(
                    file.checksumSha256 && duplicateChecksums.has(file.checksumSha256),
                  );
                  return (
                    <tr key={`pool-${file.id}`} className="hover:bg-[var(--sv-surface-muted)]/60">
                      <td className="py-3 px-3">
                        <div className="font-medium text-[var(--sv-text)] flex items-center gap-2">
                          <span className="truncate max-w-[230px]">{file.name}</span>
                          {isDup && (
                            <span className="inline-flex items-center gap-1 text-[11px] font-medium text-[var(--sv-accent-link)]">
                              <CopyCheck className="w-3.5 h-3.5" aria-hidden="true" />
                              Duplicate
                            </span>
                          )}
                        </div>
                        <div className="text-xs text-[var(--sv-text-secondary)]">
                          {DRAWER_LABELS[file.drawerSlug]} · {formatDateTime(file.createdAt)}
                        </div>
                      </td>
                      <td className="py-3 px-3 text-xs text-[var(--sv-text-secondary)]">
                        <div className="flex items-center gap-2">
                          <ProviderLogo provider={file.preset ?? file.provider} size="sm" />
                          <div className="min-w-0">
                            <div className="font-medium text-[var(--sv-text)] truncate">
                              {file.accountLabel}
                            </div>
                            <div className="text-[11px]">
                              {resolvePooledDisplayName(file.provider, file.preset)}
                              {file.isChunked ? ` · Split across ${file.chunkCount} chunks` : ''}
                            </div>
                          </div>
                        </div>
                      </td>
                      <td className="py-3 px-3 text-xs text-right tabular-nums text-[var(--sv-text)]">
                        {formatBytes(file.size)}
                      </td>
                      <td className="py-3 px-3">
                        <div className="flex flex-col items-start gap-1">
                          <StatusBadge
                            compact
                            tone={file.status === 'active' ? 'success' : 'warning'}
                            label={file.status === 'active' ? 'Verified' : 'Unavailable'}
                          />
                          <span className="text-[11px] text-[var(--sv-text-secondary)] tabular-nums">
                            {file.hasReplica && file.replicaAccountLabel
                              ? `Replica on ${file.replicaAccountLabel}`
                              : '1 copy'}
                          </span>
                        </div>
                      </td>
                      <td className="py-3 px-3 text-right">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() =>
                              void handleDownloadWithAuth(
                                `/api/pooled/files/${encodeURIComponent(file.id)}/download`,
                                file.name,
                              )
                            }
                            className="px-2.5 py-1.5 rounded-md border border-[var(--sv-border)] bg-[var(--sv-input-bg)] text-xs font-medium text-[var(--sv-accent-link)] hover:bg-[var(--sv-surface-muted)] inline-flex items-center gap-1"
                          >
                            <Download className="w-3.5 h-3.5" aria-hidden="true" />
                            <span>Download</span>
                          </button>
                          <button
                            type="button"
                            onClick={async () => {
                              try {
                                await onDeletePooledFile(file.id);
                                setFeedback({
                                  tone: 'success',
                                  text: `Deleted "${file.name}" from pooled storage.`,
                                });
                              } catch (err) {
                                setFeedback({
                                  tone: 'error',
                                  text: err instanceof Error ? err.message : 'Delete failed',
                                });
                              }
                            }}
                            aria-label={`Delete ${file.name}`}
                            className="p-1.5 rounded-md border border-[var(--sv-border)] bg-[var(--sv-input-bg)] text-[var(--sv-error)] hover:bg-[var(--sv-error-bg)]"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}

                {filteredVaultFiles.map((file) => {
                  const isDup = duplicateChecksums.has(file.sha256_checksum);
                  const tone = file.is_legacy
                    ? 'warning'
                    : file.backup_status === 'verified'
                      ? 'success'
                      : file.backup_status === 'failed'
                        ? 'error'
                        : 'warning';
                  const statusLabel = file.is_legacy
                    ? 'Legacy Account'
                    : file.backup_status === 'verified'
                      ? 'Verified'
                      : file.backup_status === 'waiting_wifi'
                        ? 'Waiting for Wi-Fi'
                        : file.backup_status === 'not_backed_up'
                          ? 'Not Backed Up'
                          : 'Failed';
                  return (
                    <tr key={file.id} className="hover:bg-[var(--sv-surface-muted)]/60">
                      <td className="py-3 px-3">
                        <div className="font-medium text-[var(--sv-text)] flex items-center gap-2">
                          <span className="truncate max-w-[230px]">{file.name}</span>
                          {isDup && (
                            <span className="inline-flex items-center gap-1 text-[11px] font-medium text-[var(--sv-accent-link)]">
                              <CopyCheck className="w-3.5 h-3.5" aria-hidden="true" />
                              Duplicate
                            </span>
                          )}
                        </div>
                        <div className="text-xs text-[var(--sv-text-secondary)]">
                          {DRAWER_LABELS[file.drawer_slug]} · {formatDateTime(file.modified_at)}
                        </div>
                      </td>
                      <td className="py-3 px-3 text-xs text-[var(--sv-text-secondary)]">
                        <div className="flex items-center gap-2">
                          <ProviderLogo provider={file.provider} size="sm" />
                          <div className="min-w-0">
                            <div className="font-medium text-[var(--sv-text)] truncate">
                              {file.account_label || PROVIDER_LABELS[file.provider]}
                            </div>
                            <div className="font-mono truncate max-w-[210px]">
                              {file.is_legacy
                                ? file.preview_note ||
                                  'Account no longer supported — files are still in your provider account'
                                : file.remote_path}
                            </div>
                          </div>
                        </div>
                      </td>
                      <td className="py-3 px-3 text-xs text-right tabular-nums text-[var(--sv-text)]">
                        {formatBytes(file.size_bytes)}
                      </td>
                      <td className="py-3 px-3">
                        <div className="flex flex-col items-start gap-1">
                          <StatusBadge compact tone={tone} label={statusLabel} />
                          <span className="text-[11px] text-[var(--sv-text-secondary)] tabular-nums">
                            {file.replica_count} {file.replica_count === 1 ? 'copy (only copy)' : 'copies'}
                          </span>
                        </div>
                      </td>
                      <td className="py-3 px-3 text-right">
                        <div className="inline-flex items-center gap-1.5">
                          {!file.is_trashed ? (
                            <>
                              {file.is_live_remote && file.cloud_account_id && file.remote_file_id && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    void handleDownloadWithAuth(
                                      `/api/cloud-accounts/${encodeURIComponent(file.cloud_account_id!)}/files/${encodeURIComponent(file.remote_file_id!)}/download`,
                                      file.name,
                                    )
                                  }
                                  className="px-2.5 py-1.5 rounded-md border border-[var(--sv-border)] bg-[var(--sv-input-bg)] text-xs font-medium text-[var(--sv-accent-link)] hover:bg-[var(--sv-surface-muted)] inline-flex items-center gap-1"
                                >
                                  <Download className="w-3.5 h-3.5" aria-hidden="true" />
                                  <span>Download</span>
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => {
                                  setSelectedFile(file);
                                  setRenameDraft(file.name);
                                  setMoveDrawer(file.drawer_slug);
                                }}
                                className="px-2.5 py-1.5 rounded-md border border-[var(--sv-border)] bg-[var(--sv-input-bg)] text-xs font-medium hover:bg-[var(--sv-surface-muted)] inline-flex items-center gap-1"
                              >
                                <Eye className="w-3.5 h-3.5 text-[var(--sv-accent-link)]" aria-hidden="true" />
                                <span>Details</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => void handleTrashClick(file)}
                                aria-label={`Move ${file.name} to Trash`}
                                className="p-1.5 rounded-md border border-[var(--sv-border)] bg-[var(--sv-input-bg)] text-[var(--sv-error)] hover:bg-[var(--sv-error-bg)]"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </>
                          ) : (
                            <>
                              <button
                                type="button"
                                onClick={async () => {
                                  await onMutateFile({ id: file.id, action: 'restore' });
                                  setFeedback({ tone: 'success', text: `Restored "${file.name}".` });
                                }}
                                className="px-2.5 py-1.5 rounded-md border border-[var(--sv-border)] bg-[var(--sv-input-bg)] text-xs font-medium inline-flex items-center gap-1 hover:bg-[var(--sv-surface-muted)]"
                              >
                                <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                                <span>Restore</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => setSafeguardPrompt({ file, mode: 'permanent' })}
                                className="px-2.5 py-1.5 rounded-md border border-[var(--sv-error)]/40 text-xs font-medium text-[var(--sv-error)] hover:bg-[var(--sv-error-bg)]"
                              >
                                Delete Forever
                              </button>
                            </>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* File Details / Preview / Rename / Move Modal */}
      {selectedFile && (
        <div
          className="fixed inset-0 z-50 backdrop-blur-[2px] flex items-center justify-center p-4"
          style={{ backgroundColor: 'var(--sv-backdrop)' }}
          role="dialog"
          aria-modal="true"
          aria-labelledby="file-detail-title"
        >
          <div className="sv-card w-full max-w-lg rounded-2xl p-6 space-y-5">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <h2
                  id="file-detail-title"
                  className="text-lg font-semibold font-display text-[var(--sv-heading)] truncate"
                >
                  {selectedFile.name}
                </h2>
                <p className="text-xs text-[var(--sv-text-secondary)]">
                  {selectedFile.account_label || PROVIDER_LABELS[selectedFile.provider]} · {selectedFile.remote_path}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedFile(null)}
                aria-label="Close details"
                className="p-1.5 rounded-lg text-[var(--sv-text-secondary)] hover:bg-[var(--sv-surface-muted)]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="rounded-xl border border-[var(--sv-border)] bg-[var(--sv-input-bg)] p-4 space-y-2 text-xs">
              <div className="flex justify-between">
                <span className="text-[var(--sv-text-secondary)]">Storage Account</span>
                <span className="font-medium text-[var(--sv-text)]">
                  {selectedFile.account_label || PROVIDER_LABELS[selectedFile.provider]}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-[var(--sv-text-secondary)]">MIME Type</span>
                <span className="font-mono text-[var(--sv-text)]">{selectedFile.mime_type}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-[var(--sv-text-secondary)]">Lossless Size</span>
                <span className="tabular-nums font-medium">{formatBytes(selectedFile.size_bytes)}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-[var(--sv-text-secondary)]">Version / Copies</span>
                <span className="tabular-nums">
                  v{selectedFile.version_number} · {selectedFile.replica_count} replica(s)
                </span>
              </div>
              <div className="pt-1 border-t border-[var(--sv-border)]">
                <span className="text-[var(--sv-text-secondary)] block mb-1">SHA-256 Checksum</span>
                <code className="block break-all text-[11px] bg-[var(--sv-surface)] p-2 rounded border border-[var(--sv-border)]">
                  {selectedFile.sha256_checksum}
                </code>
              </div>
              {selectedFile.preview_note && (
                <p className="pt-1 text-[var(--sv-text-secondary)]">{selectedFile.preview_note}</p>
              )}
            </div>

            <div className="space-y-3">
              <div className="flex gap-2">
                <input
                  type="text"
                  value={renameDraft}
                  onChange={(e) => setRenameDraft(e.target.value)}
                  aria-label="Rename file"
                  className="flex-1 px-3 py-2 rounded-lg border border-[var(--sv-border)] bg-[var(--sv-input-bg)] text-sm text-[var(--sv-text)]"
                />
                <button
                  type="button"
                  onClick={async () => {
                    try {
                      await onMutateFile({
                        id: selectedFile.id,
                        action: 'rename',
                        name: renameDraft,
                      });
                      setSelectedFile(null);
                      setFeedback({ tone: 'success', text: `Renamed file to "${renameDraft}".` });
                    } catch (err) {
                      setFeedback({
                        tone: 'error',
                        text: err instanceof Error ? err.message : 'Rename failed',
                      });
                    }
                  }}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold border border-[var(--sv-border)] bg-[var(--sv-input-bg)] hover:bg-[var(--sv-surface-muted)]"
                >
                  <Pencil className="w-3.5 h-3.5 text-[var(--sv-accent-link)]" aria-hidden="true" />
                  <span>Rename</span>
                </button>
              </div>

              <div className="flex gap-2">
                <select
                  value={moveDrawer}
                  onChange={(e) => setMoveDrawer(e.target.value as DrawerSlug)}
                  aria-label="Target drawer"
                  className="flex-1 px-3 py-2 rounded-lg border border-[var(--sv-border)] bg-[var(--sv-input-bg)] text-sm text-[var(--sv-text)]"
                >
                  {workspace.drawers.map((d) => (
                    <option key={d.slug} value={d.slug}>
                      Move to {d.label}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={async () => {
                    await onMutateFile({
                      id: selectedFile.id,
                      action: 'move',
                      drawer_slug: moveDrawer,
                    });
                    setSelectedFile(null);
                    setFeedback({
                      tone: 'success',
                      text: `Moved "${selectedFile.name}" to ${DRAWER_LABELS[moveDrawer]}.`,
                    });
                  }}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold border border-[var(--sv-border)] bg-[var(--sv-input-bg)] hover:bg-[var(--sv-surface-muted)]"
                >
                  <FolderInput className="w-3.5 h-3.5 text-[var(--sv-accent-link)]" aria-hidden="true" />
                  <span>Move</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Single-Copy Safeguard Confirmation Modal */}
      {safeguardPrompt && (
        <div
          className="fixed inset-0 z-50 backdrop-blur-[2px] flex items-center justify-center p-4"
          style={{ backgroundColor: 'var(--sv-backdrop)' }}
          role="alertdialog"
          aria-modal="true"
          aria-labelledby="safeguard-title"
        >
          <div className="sv-card w-full max-w-md rounded-2xl border-[var(--sv-error)]/40 p-6 space-y-4">
            <h2 id="safeguard-title" className="text-lg font-semibold font-display text-[var(--sv-error)]">
              Single-Copy Protection Warning
            </h2>
            <p className="text-sm text-[var(--sv-text)]">
              <strong>{safeguardPrompt.file.name}</strong> currently has{' '}
              <strong>{safeguardPrompt.file.replica_count} copy</strong> (status:{' '}
              {safeguardPrompt.file.backup_status}). Sky Vault prevents accidental loss of your only copy.
            </p>
            <p className="text-xs text-[var(--sv-text-secondary)]">
              Recommendation: Cancel and back up this file in the Recovery Centre before deleting.
            </p>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setSafeguardPrompt(null)}
                className="px-4 py-2 rounded-lg text-xs font-semibold border border-[var(--sv-border)] bg-[var(--sv-input-bg)] hover:bg-[var(--sv-surface-muted)]"
              >
                Cancel Safely
              </button>
              <button
                type="button"
                onClick={async () => {
                  try {
                    if (safeguardPrompt.mode === 'trash') {
                      await onMutateFile({
                        id: safeguardPrompt.file.id,
                        action: 'trash',
                        confirm_only_copy: true,
                      });
                    } else {
                      await onDeletePermanent({
                        id: safeguardPrompt.file.id,
                        confirm_only_copy: true,
                      });
                    }
                    setSafeguardPrompt(null);
                    setSelectedFile(null);
                  } catch (err) {
                    setFeedback({
                      tone: 'error',
                      text: err instanceof Error ? err.message : 'Action failed',
                    });
                    setSafeguardPrompt(null);
                  }
                }}
                className="px-4 py-2 rounded-lg text-xs font-semibold bg-[var(--sv-error-fill)] text-white"
              >
                {safeguardPrompt.mode === 'trash'
                  ? 'Confirm Move to Trash'
                  : 'Confirm Permanent Delete'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Upload Modal */}
      {uploadModalOpen && (
        <div
          className="fixed inset-0 z-50 backdrop-blur-[2px] flex items-center justify-center p-4"
          style={{ backgroundColor: 'var(--sv-backdrop)' }}
          role="dialog"
          aria-modal="true"
          aria-labelledby="upload-modal-title"
        >
          <form
            onSubmit={handleUploadSubmit}
            className="sv-card w-full max-w-md rounded-2xl p-6 space-y-4"
          >
            <div className="flex items-center justify-between">
              <h2 id="upload-modal-title" className="text-lg font-semibold font-display text-[var(--sv-heading)]">
                Lossless File Upload
              </h2>
              <button
                type="button"
                onClick={() => setUploadModalOpen(false)}
                aria-label="Close upload modal"
                className="p-1.5 rounded-lg text-[var(--sv-text-secondary)] hover:bg-[var(--sv-surface-muted)]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {poolFullError && (
              <div className="rounded-xl border border-[var(--sv-warning-fill)]/40 bg-[var(--sv-warning-bg)] p-3.5 text-xs text-[var(--sv-warning)] space-y-2">
                <div className="flex items-center gap-1.5 font-semibold">
                  <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden="true" />
                  <span>All linked storage accounts are full</span>
                </div>
                <p>{poolFullError}</p>
                {onNavigate && (
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setUploadModalOpen(false);
                        onNavigate('plans');
                      }}
                      className="sv-primary-btn px-3 py-1.5 rounded-lg text-xs font-semibold"
                    >
                      Upgrade for Sky Vault Storage
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setUploadModalOpen(false);
                        onNavigate('discover');
                      }}
                      className="px-3 py-1.5 rounded-lg text-xs font-medium border border-[var(--sv-border)] bg-[var(--sv-input-bg)] text-[var(--sv-text)]"
                    >
                      Link Another Provider
                    </button>
                  </div>
                )}
              </div>
            )}

            <div className="space-y-3">
              <div>
                <label className="block text-xs font-medium text-[var(--sv-text)] mb-1">
                  Choose Local File (8 MB chunked streaming + SHA-256 verification)
                </label>
                <input
                  type="file"
                  onChange={(e) => {
                    const f = e.target.files?.[0] ?? null;
                    setUploadFileObj(f);
                    if (f && !uploadName) setUploadName(f.name);
                  }}
                  className="w-full text-xs text-[var(--sv-text-secondary)] file:mr-3 file:py-1.5 file:px-3 file:rounded-md file:border file:border-[var(--sv-border)] file:bg-[var(--sv-input-bg)] file:text-[var(--sv-text)]"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-[var(--sv-text)] mb-1">
                  Filename
                </label>
                <input
                  type="text"
                  value={uploadName}
                  onChange={(e) => setUploadName(e.target.value)}
                  placeholder="e.g. Lagos_Contract_Signed.pdf"
                  className="w-full px-3 py-2 rounded-lg border border-[var(--sv-border)] bg-[var(--sv-input-bg)] text-sm text-[var(--sv-text)]"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-[var(--sv-text)] mb-1">
                    Drawer
                  </label>
                  <select
                    value={uploadDrawer}
                    onChange={(e) => setUploadDrawer(e.target.value as DrawerSlug)}
                    className="w-full px-3 py-2 rounded-lg border border-[var(--sv-border)] bg-[var(--sv-input-bg)] text-sm text-[var(--sv-text)]"
                  >
                    {workspace.drawers.map((d) => (
                      <option key={d.slug} value={d.slug}>
                        {d.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-medium text-[var(--sv-text)] mb-1">
                    Destination Mode
                  </label>
                  <select
                    value={uploadDestination}
                    onChange={(e) => setUploadDestination(e.target.value as 'pooled' | 'sky_vault')}
                    className="w-full px-3 py-2 rounded-lg border border-[var(--sv-border)] bg-[var(--sv-input-bg)] text-sm text-[var(--sv-text)]"
                  >
                    <option value="pooled">
                      Unified Pooled Drive (Auto Overflow · {formatBytes(pooledState?.summary.totalFreeBytes ?? 0)} free)
                    </option>
                    <option value="sky_vault">
                      My Sky Vault Storage ({workspace.entitlements.has_native_vault_access ? 'Active' : 'Paid Plan'})
                    </option>
                  </select>
                </div>
              </div>

              {uploadProgress !== null && (
                <div className="space-y-1">
                  <div className="h-2 w-full rounded-full bg-[var(--sv-input-bg)] overflow-hidden">
                    <div
                      className="h-full bg-[var(--sv-accent)] transition-[width]"
                      style={{ width: `${uploadProgress}%` }}
                    />
                  </div>
                  <div className="text-[11px] text-[var(--sv-text-secondary)] text-right tabular-nums">
                    Uploading {uploadProgress}%
                  </div>
                </div>
              )}
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setUploadModalOpen(false)}
                className="px-4 py-2 rounded-lg text-xs font-medium border border-[var(--sv-border)] bg-[var(--sv-input-bg)]"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={isBusy}
                className="sv-primary-btn px-4 py-2 rounded-lg text-xs font-semibold disabled:opacity-60"
              >
                {isBusy ? 'Uploading & Verifying...' : 'Upload & Verify'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
