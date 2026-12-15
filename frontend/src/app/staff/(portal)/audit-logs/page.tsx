'use client';

import { useState, useEffect, useMemo, useCallback } from 'react';
import { useRouter } from 'next/navigation';
import { format } from 'date-fns';
import {
  ScrollText,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldCheck,
  Activity,
  Eye,
} from 'lucide-react';
import { toast } from 'sonner';

import { apiClient } from '@/lib/api';
import { useStaffAuthStore } from '@/store/staffAuth';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Skeleton } from '@/components/ui/skeleton';

interface AuditLogEntry {
  id: string;
  actorStaffId: string | null;
  actorEmail: string | null;
  action: string;
  targetType: string | null;
  targetId: string | null;
  ipAddress: string | null;
  userAgent: string | null;
  metadata: Record<string, unknown>;
  createdAt: string;
}

const AUDIT_ACTIONS = [
  { value: 'all', label: 'All Events' },
  { value: 'staff.login.success', label: 'Staff Login Success' },
  { value: 'staff.login.failed', label: 'Staff Login Failed' },
  { value: 'staff.logout', label: 'Staff Logout' },
  { value: 'staff.password.reset', label: 'Staff Password Reset' },
  { value: 'staff.token.reuse_detected', label: 'Token Reuse Detected' },
  { value: 'staff.mfa.enabled', label: 'Staff MFA Enabled' },
  { value: 'staff.mfa.disabled', label: 'Staff MFA Disabled' },
  { value: 'staff.mfa.reset_by_admin', label: 'Staff MFA Reset by Admin' },
  { value: 'staff.invite.created', label: 'Invite Created' },
  { value: 'staff.invite.accepted', label: 'Invite Accepted' },
  { value: 'staff.member.updated', label: 'Member Updated' },
  { value: 'staff.member.deactivated', label: 'Member Deactivated' },
  { value: 'customer.banned', label: 'Customer Banned' },
  { value: 'order.status.updated', label: 'Order Status Updated' },
];

const SECURITY_ALERT_ACTIONS = new Set([
  'staff.login.failed',
  'staff.token.reuse_detected',
  'customer.banned',
  'staff.member.deactivated',
  'staff.mfa.disabled',
  'staff.mfa.reset_by_admin',
]);

const PRIVILEGED_ACTIONS = new Set([
  'staff.member.updated',
  'staff.member.deactivated',
  'staff.invite.created',
  'staff.invite.accepted',
  'staff.mfa.enabled',
  'staff.mfa.disabled',
  'staff.mfa.reset_by_admin',
  'customer.banned',
]);

function getActionBadgeVariant(action: string): 'destructive' | 'default' | 'secondary' | 'outline' {
  if (action === 'staff.token.reuse_detected' || action === 'staff.login.failed' || action === 'customer.banned') {
    return 'destructive';
  }
  if (action === 'staff.member.deactivated' || action === 'staff.mfa.disabled' || action === 'staff.mfa.reset_by_admin') {
    return 'destructive';
  }
  if (action === 'staff.login.success' || action === 'staff.mfa.enabled' || action === 'staff.invite.accepted') {
    return 'default';
  }
  if (action === 'staff.member.updated' || action === 'staff.invite.created' || action === 'staff.password.reset') {
    return 'secondary';
  }
  return 'outline';
}

export default function AuditLogsPage() {
  const router = useRouter();
  const { staff } = useStaffAuthStore();

  const [logs, setLogs] = useState<AuditLogEntry[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [actionFilter, setActionFilter] = useState<string>('all');
  const [limit, setLimit] = useState<string>('50');
  const [searchTerm, setSearchTerm] = useState('');
  const [selectedLog, setSelectedLog] = useState<AuditLogEntry | null>(null);

  const isAdmin = staff?.role === 'admin';

  useEffect(() => {
    if (staff && !isAdmin) {
      router.replace('/staff?denied=true');
    }
  }, [staff, isAdmin, router]);

  const fetchLogs = useCallback(async () => {
    if (!isAdmin) return;
    setIsLoading(true);
    try {
      const params = new URLSearchParams();
      params.set('limit', limit);
      if (actionFilter !== 'all') {
        params.set('action', actionFilter);
      }
      const { data } = await apiClient.get<AuditLogEntry[]>(`/admin/audit-logs?${params.toString()}`);
      setLogs(Array.isArray(data) ? data : []);
    } catch (error: any) {
      toast.error(error?.response?.data?.error || 'Failed to load audit logs');
    } finally {
      setIsLoading(false);
    }
  }, [actionFilter, limit, isAdmin]);

  useEffect(() => {
    fetchLogs();
  }, [fetchLogs]);

  const filteredLogs = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    if (!q) return logs;
    return logs.filter((entry) => {
      const haystack = [
        entry.action,
        entry.actorEmail || '',
        entry.actorStaffId || '',
        entry.targetType || '',
        entry.targetId || '',
        entry.ipAddress || '',
        JSON.stringify(entry.metadata || {}),
      ]
        .join(' ')
        .toLowerCase();
      return haystack.includes(q);
    });
  }, [logs, searchTerm]);

  const stats = useMemo(() => {
    let alerts = 0;
    let privileged = 0;
    for (const log of logs) {
      if (SECURITY_ALERT_ACTIONS.has(log.action)) alerts++;
      if (PRIVILEGED_ACTIONS.has(log.action)) privileged++;
    }
    return { total: logs.length, alerts, privileged };
  }, [logs]);

  if (!isAdmin) {
    return null;
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight flex items-center gap-2">
            <ScrollText className="h-6 w-6 text-primary" />
            Security &amp; Audit Logs
          </h1>
          <p className="text-sm text-muted-foreground">
            Append-only administrative and staff authentication activity trail.
          </p>
        </div>
        <Button variant="outline" size="sm" onClick={fetchLogs} disabled={isLoading}>
          <RefreshCw className={`h-4 w-4 mr-2 ${isLoading ? 'animate-spin' : ''}`} />
          Refresh
        </Button>
      </div>

      {/* Summary Metric Cards */}
      <div className="grid gap-4 sm:grid-cols-3">
        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-sm font-medium">Loaded Events</CardTitle>
            <Activity className="h-4 w-4 text-muted-foreground" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold">{stats.total}</div>
            <p className="text-xs text-muted-foreground">Up to {limit} most recent records</p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-sm font-medium">Security Alerts</CardTitle>
            <ShieldAlert className="h-4 w-4 text-destructive" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold">{stats.alerts}</div>
            <p className="text-xs text-muted-foreground">Failed logins, reuse detections, bans &amp; disables</p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-sm font-medium">Privileged Changes</CardTitle>
            <ShieldCheck className="h-4 w-4 text-primary" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold">{stats.privileged}</div>
            <p className="text-xs text-muted-foreground">Role, permission, invite, MFA &amp; account mutations</p>
          </CardContent>
        </Card>
      </div>

      {/* Filters & Log Table */}
      <Card>
        <CardHeader className="space-y-4">
          <div className="flex flex-col gap-1">
            <CardTitle>Event History</CardTitle>
            <CardDescription>
              Filter by event type or search by staff email, target ID, IP address, or metadata.
            </CardDescription>
          </div>
          <div className="flex flex-col gap-3 md:flex-row md:items-center">
            <div className="relative flex-1">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
              <Input
                placeholder="Search email, IP, target ID, or metadata..."
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                className="pl-9"
              />
            </div>

            <div className="flex items-center gap-2">
              <Select value={actionFilter} onValueChange={(v) => setActionFilter(v || 'all')}>
                <SelectTrigger className="w-[220px]">
                  <SelectValue placeholder="Filter by event" />
                </SelectTrigger>
                <SelectContent>
                  {AUDIT_ACTIONS.map((a) => (
                    <SelectItem key={a.value} value={a.value}>
                      {a.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>

              <Select value={limit} onValueChange={(v) => setLimit(v || '50')}>
                <SelectTrigger className="w-[110px]">
                  <SelectValue placeholder="Limit" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="25">25 rows</SelectItem>
                  <SelectItem value="50">50 rows</SelectItem>
                  <SelectItem value="100">100 rows</SelectItem>
                  <SelectItem value="200">200 rows</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
        </CardHeader>

        <CardContent>
          {isLoading ? (
            <div className="space-y-2">
              {Array.from({ length: 6 }).map((_, idx) => (
                <Skeleton key={idx} className="h-12 w-full rounded-md" />
              ))}
            </div>
          ) : filteredLogs.length === 0 ? (
            <div className="py-12 text-center text-sm text-muted-foreground">
              No audit events match the current filter.
            </div>
          ) : (
            <div className="rounded-md border overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Timestamp</TableHead>
                    <TableHead>Event</TableHead>
                    <TableHead>Actor</TableHead>
                    <TableHead>Target</TableHead>
                    <TableHead>Client IP</TableHead>
                    <TableHead className="text-right">Details</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {filteredLogs.map((entry) => (
                    <TableRow key={entry.id}>
                      <TableCell className="whitespace-nowrap font-mono text-xs text-muted-foreground">
                        {format(new Date(entry.createdAt), 'yyyy-MM-dd HH:mm:ss')}
                      </TableCell>
                      <TableCell>
                        <Badge variant={getActionBadgeVariant(entry.action)} className="font-mono text-[11px]">
                          {entry.action}
                        </Badge>
                      </TableCell>
                      <TableCell className="text-sm">
                        <div className="font-medium truncate max-w-[200px]">
                          {entry.actorEmail || 'System / Unknown'}
                        </div>
                        {entry.actorStaffId && (
                          <div className="text-[11px] font-mono text-muted-foreground truncate max-w-[180px]">
                            {entry.actorStaffId}
                          </div>
                        )}
                      </TableCell>
                      <TableCell className="text-sm">
                        {entry.targetType ? (
                          <div className="flex flex-col">
                            <span className="text-xs uppercase tracking-wide text-muted-foreground">
                              {entry.targetType}
                            </span>
                            <span className="font-mono text-xs truncate max-w-[180px]">
                              {entry.targetId || '—'}
                            </span>
                          </div>
                        ) : (
                          <span className="text-muted-foreground">—</span>
                        )}
                      </TableCell>
                      <TableCell className="font-mono text-xs text-muted-foreground">
                        {entry.ipAddress || '—'}
                      </TableCell>
                      <TableCell className="text-right">
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => setSelectedLog(entry)}
                        >
                          <Eye className="h-4 w-4 mr-1" />
                          Inspect
                        </Button>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Metadata Inspection Dialog */}
      <Dialog open={!!selectedLog} onOpenChange={(open) => !open && setSelectedLog(null)}>
        <DialogContent className="max-w-xl">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 font-mono text-base">
              {selectedLog?.action}
            </DialogTitle>
            <DialogDescription>
              {selectedLog ? format(new Date(selectedLog.createdAt), 'PPpp') : ''}
            </DialogDescription>
          </DialogHeader>
          {selectedLog && (
            <div className="space-y-4 text-sm">
              <div className="grid grid-cols-2 gap-3 rounded-lg border p-3 bg-muted/30">
                <div>
                  <p className="text-xs text-muted-foreground">Actor Email</p>
                  <p className="font-medium break-all">{selectedLog.actorEmail || '—'}</p>
                </div>
                <div>
                  <p className="text-xs text-muted-foreground">Actor Staff ID</p>
                  <p className="font-mono text-xs break-all">{selectedLog.actorStaffId || '—'}</p>
                </div>
                <div>
                  <p className="text-xs text-muted-foreground">Target</p>
                  <p className="font-mono text-xs break-all">
                    {selectedLog.targetType ? `${selectedLog.targetType}: ${selectedLog.targetId || '—'}` : '—'}
                  </p>
                </div>
                <div>
                  <p className="text-xs text-muted-foreground">Client IP</p>
                  <p className="font-mono text-xs">{selectedLog.ipAddress || '—'}</p>
                </div>
              </div>

              <div>
                <p className="text-xs text-muted-foreground mb-1">User Agent</p>
                <p className="text-xs font-mono rounded-md bg-muted p-2 break-all">
                  {selectedLog.userAgent || '—'}
                </p>
              </div>

              <div>
                <p className="text-xs text-muted-foreground mb-1">Metadata Payload</p>
                <pre className="text-xs font-mono rounded-md bg-muted p-3 overflow-x-auto max-h-64">
                  {JSON.stringify(selectedLog.metadata || {}, null, 2)}
                </pre>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
