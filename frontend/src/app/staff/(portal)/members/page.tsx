'use client';

import { useState, useEffect, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { useForm, Controller } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { apiClient } from '@/lib/api';
import { toast } from 'sonner';
import { useStaffAuthStore } from '@/store/staffAuth';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Skeleton } from '@/components/ui/skeleton';
import { format } from 'date-fns';
import { 
  Mail, 
  ShieldCheck, 
  ShieldAlert, 
  Edit3, 
  UserCheck, 
  UserX, 
  Users, 
  Sparkles, 
  Check, 
  X,
  KeyRound,
  Loader2 
} from 'lucide-react';
import { CreateInviteSchema, CreateInviteFormData, StaffPermissions, StaffPermission } from '@/lib/validations';

interface StaffMember {
  id: string;
  email: string;
  role: 'admin' | 'manager';
  permissions: string[];
  firstName: string | null;
  lastName: string | null;
  avatarUrl: string | null;
  isActive: boolean;
  totpEnabled?: boolean;
  createdAt: string;
}

const PERMISSION_TAXONOMY = [
  {
    category: 'Catalog Management',
    items: [
      { key: 'catalog:read', label: 'View Catalog', desc: 'Browse products, categories & attributes' },
      { key: 'catalog:write', label: 'Manage Products & Categories', desc: 'Create, edit stock/prices & upload images' },
      { key: 'catalog:delete', label: 'Delete Catalog Items', desc: 'Permanently remove products or categories' },
    ]
  },
  {
    category: 'Order Fulfillment',
    items: [
      { key: 'orders:read', label: 'View Orders', desc: 'Browse customer orders and fulfillment details' },
      { key: 'orders:write', label: 'Update Order Status', desc: 'Advance order fulfillment pipeline' },
    ]
  },
  {
    category: 'Customer Support',
    items: [
      { key: 'customers:read', label: 'View Customers', desc: 'Browse customer accounts and profile data' },
    ]
  },
  {
    category: 'Financial Analytics',
    items: [
      { key: 'analytics:read', label: 'View Revenue & Overview Stats', desc: 'Inspect financial summary cards on Overview' },
    ]
  }
];

export default function MembersDashboard() {
  const router = useRouter();
  const { staff } = useStaffAuthStore();
  const [members, setMembers] = useState<StaffMember[]>([]);
  const [isLoadingMembers, setIsLoadingMembers] = useState(true);
  const [isSendingInvite, setIsSendingInvite] = useState(false);
  const [selectedPermissions, setSelectedPermissions] = useState<string[]>([
    'catalog:read',
    'orders:read',
    'orders:write',
    'analytics:read'
  ]);

  // Editing state for modal
  const [editingMember, setEditingMember] = useState<StaffMember | null>(null);
  const [editPermissions, setEditPermissions] = useState<string[]>([]);
  const [editRole, setEditRole] = useState<'manager' | 'admin'>('manager');
  const [isSavingEdit, setIsSavingEdit] = useState(false);

  // Client-side guard: Strictly Admin
  useEffect(() => {
    if (staff && staff.role !== 'admin') {
      router.replace('/staff?denied=true');
    }
  }, [staff, router]);

  const {
    register,
    handleSubmit,
    control,
    watch,
    reset,
    formState: { errors }
  } = useForm<CreateInviteFormData>({
    resolver: zodResolver(CreateInviteSchema),
    defaultValues: {
      email: '',
      role: 'manager'
    }
  });

  const selectedRole = watch('role');

  const fetchMembers = async () => {
    try {
      const res = await apiClient.get('/admin/members');
      setMembers(res.data);
    } catch (err: any) {
      toast.error('Failed to load team members');
    } finally {
      setIsLoadingMembers(false);
    }
  };

  useEffect(() => {
    fetchMembers();
  }, []);

  const handleTogglePermission = (key: string) => {
    setSelectedPermissions(prev => 
      prev.includes(key) ? prev.filter(p => p !== key) : [...prev, key]
    );
  };

  const applyPreset = (preset: 'fulfillment' | 'catalog' | 'full' | 'clear') => {
    if (preset === 'fulfillment') {
      setSelectedPermissions(['orders:read', 'orders:write']);
    } else if (preset === 'catalog') {
      setSelectedPermissions(['catalog:read', 'catalog:write']);
    } else if (preset === 'full') {
      setSelectedPermissions([...StaffPermissions]);
    } else if (preset === 'clear') {
      setSelectedPermissions([]);
    }
  };

  const handleSendInvite = async (data: CreateInviteFormData) => {
    setIsSendingInvite(true);

    try {
      await apiClient.post('/admin/invites', {
        email: data.email.trim().toLowerCase(),
        role: data.role,
        permissions: data.role === 'admin' ? [] : selectedPermissions
      });
      toast.success(`Invite sent successfully to ${data.email}`);
      reset({ email: '', role: 'manager' });
      setSelectedPermissions(['catalog:read', 'orders:read', 'orders:write', 'analytics:read']);
    } catch (error: any) {
      const responseData = error.response?.data;
      if (responseData?.details && Array.isArray(responseData.details) && responseData.details.length > 0) {
        toast.error(responseData.details[0].message || 'Invalid invite details');
      } else {
        toast.error(responseData?.error || 'Failed to send invite');
      }
    } finally {
      setIsSendingInvite(false);
    }
  };

  // Open edit modal
  const openEditModal = (member: StaffMember) => {
    setEditingMember(member);
    setEditRole(member.role);
    setEditPermissions(Array.isArray(member.permissions) ? member.permissions : []);
  };

  const handleToggleEditPermission = (key: string) => {
    setEditPermissions(prev => 
      prev.includes(key) ? prev.filter(p => p !== key) : [...prev, key]
    );
  };

  const handleSaveMemberEdit = async () => {
    if (!editingMember) return;
    setIsSavingEdit(true);

    try {
      const res = await apiClient.put(`/admin/members/${editingMember.id}`, {
        role: editRole,
        permissions: editRole === 'admin' ? [] : editPermissions
      });
      toast.success(`Updated ${res.data.email} successfully`);
      setEditingMember(null);
      fetchMembers();
    } catch (err: any) {
      toast.error(err.response?.data?.error || 'Failed to update member');
    } finally {
      setIsSavingEdit(false);
    }
  };

  const handleToggleActiveStatus = async (member: StaffMember) => {
    const nextStatus = !member.isActive;
    try {
      await apiClient.put(`/admin/members/${member.id}`, {
        isActive: nextStatus
      });
      toast.success(`Account ${nextStatus ? 'activated' : 'deactivated'} for ${member.email}`);
      fetchMembers();
    } catch (err: any) {
      toast.error(err.response?.data?.error || 'Failed to update account status');
    }
  };

  const handleResetMemberMfa = async (member: StaffMember) => {
    try {
      await apiClient.delete(`/admin/members/${member.id}/mfa`);
      toast.success(`Two-factor authentication reset for ${member.email}`);
      fetchMembers();
    } catch (err: any) {
      toast.error(err.response?.data?.error || 'Failed to reset two-factor authentication');
    }
  };

  return (
    <div className="space-y-10 max-w-6xl">
      {/* 1. Invite Staff Member Section */}
      <Card>
        <CardHeader>
          <div className="flex items-center gap-2">
            <div className="p-2 rounded-lg bg-primary/10 text-primary">
              <ShieldCheck className="w-5 h-5" />
            </div>
            <div>
              <CardTitle>Invite Staff Member</CardTitle>
              <CardDescription>
                Invite a new team member and configure their operational permissions.
              </CardDescription>
            </div>
          </div>
        </CardHeader>
        <CardContent>
          <form onSubmit={handleSubmit(handleSendInvite)} className="space-y-6">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <Label htmlFor="email">Email Address</Label>
                <Input 
                  id="email" 
                  type="email" 
                  placeholder="colleague@acme.com"
                  autoComplete="email"
                  {...register('email')}
                />
                {errors.email && (
                  <p className="text-xs text-destructive">{errors.email.message}</p>
                )}
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="role">Role</Label>
                <Controller
                  control={control}
                  name="role"
                  render={({ field }) => (
                    <Select value={field.value} onValueChange={field.onChange}>
                      <SelectTrigger id="role" className="w-full">
                        <SelectValue placeholder="Select role">
                          {(val) => {
                            if (val === 'manager') return 'Manager (Configurable Permissions)';
                            if (val === 'admin') return 'Admin (Irrevocable Superuser)';
                            return undefined;
                          }}
                        </SelectValue>
                      </SelectTrigger>
                      <SelectContent className="w-[var(--anchor-width)] min-w-[280px]">
                        <SelectItem value="manager">
                          <div className="flex flex-col py-0.5 text-left">
                            <span className="font-medium text-foreground">Manager</span>
                            <span className="text-xs text-muted-foreground">Configurable permissions & access</span>
                          </div>
                        </SelectItem>
                        <SelectItem value="admin">
                          <div className="flex flex-col py-0.5 text-left">
                            <span className="font-medium text-foreground">Admin</span>
                            <span className="text-xs text-muted-foreground">Irrevocable superuser (full access)</span>
                          </div>
                        </SelectItem>
                      </SelectContent>
                    </Select>
                  )}
                />
                {errors.role && (
                  <p className="text-xs text-destructive">{errors.role.message}</p>
                )}
              </div>
            </div>

            {/* Granular Permission Checklist (Visible when role is manager) */}
            {selectedRole === 'manager' ? (
              <div className="space-y-4 pt-2 border-t">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <div>
                    <h4 className="text-sm font-semibold text-foreground">Manager Permissions</h4>
                    <p className="text-xs text-muted-foreground">Select the capabilities this manager is authorized to perform.</p>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    <Button type="button" variant="outline" size="sm" className="h-7 text-xs" onClick={() => applyPreset('fulfillment')}>
                      Fulfillment Lead
                    </Button>
                    <Button type="button" variant="outline" size="sm" className="h-7 text-xs" onClick={() => applyPreset('catalog')}>
                      Catalog Lead
                    </Button>
                    <Button type="button" variant="outline" size="sm" className="h-7 text-xs" onClick={() => applyPreset('full')}>
                      All Ops
                    </Button>
                    <Button type="button" variant="ghost" size="sm" className="h-7 text-xs text-muted-foreground" onClick={() => applyPreset('clear')}>
                      Clear
                    </Button>
                  </div>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  {PERMISSION_TAXONOMY.map(group => (
                    <div key={group.category} className="rounded-lg border bg-card/50 p-4 space-y-3">
                      <span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                        {group.category}
                      </span>
                      <div className="space-y-2">
                        {group.items.map(item => {
                          const isChecked = selectedPermissions.includes(item.key);
                          return (
                            <div 
                              key={item.key}
                              onClick={() => handleTogglePermission(item.key)}
                              className={`flex items-start gap-3 p-2.5 rounded-md border cursor-pointer transition-colors ${
                                isChecked ? 'border-primary/50 bg-primary/5' : 'border-border/60 hover:bg-muted/50'
                              }`}
                            >
                              <div className={`mt-0.5 w-4 h-4 rounded border flex items-center justify-center shrink-0 transition-colors ${
                                isChecked ? 'bg-primary border-primary text-primary-foreground' : 'border-muted-foreground/40'
                              }`}>
                                {isChecked && <Check className="w-3 h-3 stroke-[3]" />}
                              </div>
                              <div className="flex flex-col">
                                <span className="text-xs font-medium leading-none text-foreground">{item.label}</span>
                                <span className="text-[11px] text-muted-foreground mt-1 leading-snug">{item.desc}</span>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            ) : (
              <div className="rounded-lg border border-primary/20 bg-primary/5 p-4 flex items-center gap-3">
                <Sparkles className="w-5 h-5 text-primary shrink-0" />
                <p className="text-xs text-muted-foreground leading-relaxed">
                  <strong className="text-foreground">Full Administrative Authority:</strong> Admins automatically bypass all permission checks, with complete access to inventory, orders, customer bans, Stripe secrets, and staff provisioning.
                </p>
              </div>
            )}

            <div className="pt-2">
              <Button type="submit" disabled={isSendingInvite} className="w-full sm:w-auto">
                <Mail className="w-4 h-4 mr-2" />
                {isSendingInvite ? 'Sending Invitation...' : 'Send Invitation'}
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>

      {/* 2. Active Team Members Section */}
      <div className="space-y-4">
        <div className="flex items-center justify-between">
          <div>
            <h3 className="text-lg font-semibold tracking-tight">Back-Office Team Members</h3>
            <p className="text-sm text-muted-foreground">Manage active accounts, roles, and granular permissions.</p>
          </div>
          <Badge variant="outline" className="gap-1 font-mono text-xs">
            <Users className="w-3.5 h-3.5" />
            {members.length} {members.length === 1 ? 'Member' : 'Members'}
          </Badge>
        </div>

        <div className="rounded-md border bg-card overflow-hidden">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Staff Member</TableHead>
                <TableHead>Role</TableHead>
                <TableHead>Permissions</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Joined Date</TableHead>
                <TableHead className="text-right">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {isLoadingMembers ? (
                Array.from({ length: 3 }).map((_, i) => (
                  <TableRow key={i}>
                    <TableCell><Skeleton className="h-9 w-40" /></TableCell>
                    <TableCell><Skeleton className="h-6 w-16 rounded-full" /></TableCell>
                    <TableCell><Skeleton className="h-6 w-32 rounded-full" /></TableCell>
                    <TableCell><Skeleton className="h-6 w-16 rounded-full" /></TableCell>
                    <TableCell><Skeleton className="h-4 w-24" /></TableCell>
                    <TableCell className="text-right"><Skeleton className="h-8 w-20 ml-auto rounded-md" /></TableCell>
                  </TableRow>
                ))
              ) : members.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={6} className="h-32 text-center text-muted-foreground">
                    No staff accounts found.
                  </TableCell>
                </TableRow>
              ) : (
                members.map((member) => {
                  const isCurrentAdmin = member.id === staff?.id;
                  const memberPermissions = Array.isArray(member.permissions) ? member.permissions : [];

                  return (
                    <TableRow key={member.id} className={!member.isActive ? 'opacity-60 bg-muted/20' : ''}>
                      <TableCell>
                        <div className="flex items-center gap-3">
                          <Avatar className="h-8 w-8 border">
                            <AvatarImage src={member.avatarUrl || ''} />
                            <AvatarFallback>
                              {member.firstName ? member.firstName[0]?.toUpperCase() : member.email[0]?.toUpperCase()}
                            </AvatarFallback>
                          </Avatar>
                          <div className="flex flex-col">
                            <span className="text-sm font-medium text-foreground flex items-center gap-1.5">
                              {member.firstName ? `${member.firstName} ${member.lastName || ''}`.trim() : 'Staff Member'}
                              {isCurrentAdmin && (
                                <Badge variant="secondary" className="text-[10px] py-0 px-1.5">You</Badge>
                              )}
                            </span>
                            <span className="text-xs text-muted-foreground">{member.email}</span>
                          </div>
                        </div>
                      </TableCell>
                      <TableCell>
                        <Badge 
                          variant={member.role === 'admin' ? 'default' : 'secondary'}
                          className="capitalize text-xs font-medium"
                        >
                          {member.role}
                        </Badge>
                      </TableCell>
                      <TableCell>
                        {member.role === 'admin' ? (
                          <Badge variant="outline" className="text-xs border-primary/30 text-primary">
                            Full Admin Bypass
                          </Badge>
                        ) : memberPermissions.length === 0 ? (
                          <Badge variant="outline" className="text-xs text-muted-foreground">
                            No Permissions
                          </Badge>
                        ) : (
                          <div className="flex flex-wrap gap-1 max-w-[280px]">
                            {memberPermissions.map((perm) => (
                              <Badge key={perm} variant="secondary" className="text-[10px] font-mono py-0 px-1.5">
                                {perm}
                              </Badge>
                            ))}
                          </div>
                        )}
                      </TableCell>
                      <TableCell>
                        <div className="flex items-center gap-1.5 flex-wrap">
                          {member.isActive ? (
                            <Badge className="bg-emerald-100 text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-400 gap-1 text-xs">
                              <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" /> Active
                            </Badge>
                          ) : (
                            <Badge variant="destructive" className="gap-1 text-xs">
                              <span className="w-1.5 h-1.5 rounded-full bg-destructive-foreground" /> Disabled
                            </Badge>
                          )}
                          {member.totpEnabled && (
                            <Badge variant="outline" className="gap-1 text-[10px] font-mono">
                              <KeyRound className="w-2.5 h-2.5" /> 2FA
                            </Badge>
                          )}
                        </div>
                      </TableCell>
                      <TableCell className="text-xs text-muted-foreground">
                        {format(new Date(member.createdAt), 'MMM dd, yyyy')}
                      </TableCell>
                      <TableCell className="text-right">
                        <div className="flex items-center justify-end gap-2">
                          <Button 
                            variant="outline" 
                            size="sm" 
                            className="h-8 text-xs" 
                            onClick={() => openEditModal(member)}
                          >
                            <Edit3 className="w-3.5 h-3.5 mr-1" />
                            Edit
                          </Button>

                          {!isCurrentAdmin && member.totpEnabled && (
                            <AlertDialog>
                              <AlertDialogTrigger render={
                                <Button
                                  variant="ghost"
                                  size="sm"
                                  className="h-8 text-xs text-amber-600 hover:text-amber-700"
                                >
                                  <KeyRound className="w-3.5 h-3.5 mr-1" />
                                  Reset 2FA
                                </Button>
                              } />
                              <AlertDialogContent>
                                <AlertDialogHeader>
                                  <AlertDialogTitle>Reset Two-Factor Authentication?</AlertDialogTitle>
                                  <AlertDialogDescription>
                                    This will disable 2FA, clear all recovery codes, and revoke active sessions for {member.email}. They will sign in with their password and can re-enroll 2FA afterward.
                                  </AlertDialogDescription>
                                </AlertDialogHeader>
                                <AlertDialogFooter>
                                  <AlertDialogCancel>Cancel</AlertDialogCancel>
                                  <AlertDialogAction
                                    onClick={() => handleResetMemberMfa(member)}
                                    className="bg-amber-600 text-white hover:bg-amber-700"
                                  >
                                    Reset 2FA
                                  </AlertDialogAction>
                                </AlertDialogFooter>
                              </AlertDialogContent>
                            </AlertDialog>
                          )}

                          {!isCurrentAdmin && (
                            <AlertDialog>
                              <AlertDialogTrigger render={
                                <Button 
                                  variant={member.isActive ? 'ghost' : 'outline'} 
                                  size="sm" 
                                  className={`h-8 text-xs ${member.isActive ? 'text-destructive hover:text-destructive' : 'text-emerald-600'}`}
                                >
                                  {member.isActive ? <UserX className="w-3.5 h-3.5 mr-1" /> : <UserCheck className="w-3.5 h-3.5 mr-1" />}
                                  {member.isActive ? 'Deactivate' : 'Reactivate'}
                                </Button>
                              } />
                              <AlertDialogContent>
                                <AlertDialogHeader>
                                  <AlertDialogTitle>
                                    {member.isActive ? 'Deactivate Staff Account?' : 'Reactivate Staff Account?'}
                                  </AlertDialogTitle>
                                  <AlertDialogDescription>
                                    {member.isActive
                                      ? `This will immediately revoke ${member.email}'s session and prevent them from accessing the staff portal.`
                                      : `This will restore back-office access for ${member.email}.`
                                    }
                                  </AlertDialogDescription>
                                </AlertDialogHeader>
                                <AlertDialogFooter>
                                  <AlertDialogCancel>Cancel</AlertDialogCancel>
                                  <AlertDialogAction 
                                    onClick={() => handleToggleActiveStatus(member)}
                                    className={member.isActive ? 'bg-destructive text-destructive-foreground hover:bg-destructive/90' : ''}
                                  >
                                    {member.isActive ? 'Deactivate' : 'Reactivate'}
                                  </AlertDialogAction>
                                </AlertDialogFooter>
                              </AlertDialogContent>
                            </AlertDialog>
                          )}
                        </div>
                      </TableCell>
                    </TableRow>
                  );
                })
              )}
            </TableBody>
          </Table>
        </div>
      </div>

      {/* 3. Edit Member Permissions Modal */}
      <Dialog open={!!editingMember} onOpenChange={(open) => { if (!open) setEditingMember(null); }}>
        <DialogContent className="sm:max-w-[620px] max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Edit Member Permissions</DialogTitle>
            <DialogDescription>
              Update role and granular permissions for <strong className="text-foreground">{editingMember?.email}</strong>. Changes take effect immediately.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-5 py-3">
            <div className="space-y-1.5">
              <Label>Role</Label>
              <Select 
                value={editRole} 
                onValueChange={(val) => { if (val === 'manager' || val === 'admin') setEditRole(val); }}
                disabled={editingMember?.id === staff?.id}
              >
                <SelectTrigger className="w-full">
                  <SelectValue placeholder="Select role">
                    {(val) => {
                      if (val === 'manager') return 'Manager (Configurable Permissions)';
                      if (val === 'admin') return 'Admin (Irrevocable Superuser)';
                      return undefined;
                    }}
                  </SelectValue>
                </SelectTrigger>
                <SelectContent className="w-[var(--anchor-width)] min-w-[280px]">
                  <SelectItem value="manager">
                    <div className="flex flex-col py-0.5 text-left">
                      <span className="font-medium text-foreground">Manager</span>
                      <span className="text-xs text-muted-foreground">Configurable permissions & access</span>
                    </div>
                  </SelectItem>
                  <SelectItem value="admin">
                    <div className="flex flex-col py-0.5 text-left">
                      <span className="font-medium text-foreground">Admin</span>
                      <span className="text-xs text-muted-foreground">Irrevocable superuser (full access)</span>
                    </div>
                  </SelectItem>
                </SelectContent>
              </Select>
              {editingMember?.id === staff?.id && (
                <p className="text-[11px] text-muted-foreground">You cannot change your own admin role.</p>
              )}
            </div>

            {editRole === 'manager' ? (
              <div className="space-y-4 pt-2 border-t">
                <div className="flex items-center justify-between">
                  <h4 className="text-sm font-semibold text-foreground">Assigned Permissions</h4>
                  <div className="flex gap-1.5">
                    <Button 
                      type="button" 
                      variant="outline" 
                      size="sm" 
                      className="h-6 text-[11px] px-2"
                      onClick={() => setEditPermissions([...StaffPermissions])}
                    >
                      Select All
                    </Button>
                    <Button 
                      type="button" 
                      variant="ghost" 
                      size="sm" 
                      className="h-6 text-[11px] px-2 text-muted-foreground"
                      onClick={() => setEditPermissions([])}
                    >
                      Clear
                    </Button>
                  </div>
                </div>

                <div className="space-y-3">
                  {PERMISSION_TAXONOMY.map(group => (
                    <div key={group.category} className="rounded-lg border bg-card/50 p-3 space-y-2">
                      <span className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                        {group.category}
                      </span>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        {group.items.map(item => {
                          const isChecked = editPermissions.includes(item.key);
                          return (
                            <div 
                              key={item.key}
                              onClick={() => handleToggleEditPermission(item.key)}
                              className={`flex items-start gap-2.5 p-2 rounded-md border cursor-pointer transition-colors ${
                                isChecked ? 'border-primary/50 bg-primary/5' : 'border-border/60 hover:bg-muted/50'
                              }`}
                            >
                              <div className={`mt-0.5 w-3.5 h-3.5 rounded border flex items-center justify-center shrink-0 transition-colors ${
                                isChecked ? 'bg-primary border-primary text-primary-foreground' : 'border-muted-foreground/40'
                              }`}>
                                {isChecked && <Check className="w-2.5 h-2.5 stroke-[3]" />}
                              </div>
                              <div className="flex flex-col">
                                <span className="text-xs font-medium text-foreground">{item.label}</span>
                                <span className="text-[10px] text-muted-foreground leading-snug">{item.desc}</span>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            ) : (
              <div className="rounded-lg border border-primary/20 bg-primary/5 p-4 flex items-center gap-3">
                <Sparkles className="w-5 h-5 text-primary shrink-0" />
                <p className="text-xs text-muted-foreground leading-relaxed">
                  <strong className="text-foreground">Superuser Access:</strong> Admins receive automatic wildcard bypass for all permissions.
                </p>
              </div>
            )}
          </div>

          <DialogFooter>
            <Button variant="outline" onClick={() => setEditingMember(null)} disabled={isSavingEdit}>
              Cancel
            </Button>
            <Button onClick={handleSaveMemberEdit} disabled={isSavingEdit}>
              {isSavingEdit && <Loader2 className="w-4 h-4 mr-2 animate-spin" />}
              {isSavingEdit ? 'Saving...' : 'Save Permissions'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
