'use client';

import { useState } from 'react';
import { apiClient } from '@/lib/api';
import { toast } from 'sonner';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Mail } from 'lucide-react';

export default function StaffDashboard() {
    const [email, setEmail] = useState('');
    const [role, setRole] = useState('manager');
    const [loading, setLoading] = useState(false);

    const handleSendInvite = async (e: React.FormEvent) => {
        e.preventDefault();
        setLoading(true);

        try {
            await apiClient.post('/admin/invites', { email, role });
            toast.success(`Invite sent successfully to ${email}`);
            setEmail('');
            setRole('manager');
        } catch (error: any) {
            toast.error(error.response?.data?.error || 'Failed to send invite');
        } finally {
            setLoading(false);
        }
    };

    return (
        <div className="space-y-6 max-w-2xl">
            <h1 className="text-3xl font-bold tracking-tight">Staff Management</h1>
            
            <Card>
                <CardHeader>
                    <CardTitle>Invite Staff Member</CardTitle>
                    <CardDescription>
                        Send an email invitation allowing a new staff member to create their account and set their password.
                        The invitation link will expire in 48 hours.
                    </CardDescription>
                </CardHeader>
                <CardContent>
                    <form onSubmit={handleSendInvite} className="space-y-4">
                        <div className="space-y-2">
                            <Label htmlFor="email">Email Address</Label>
                            <Input 
                                id="email" 
                                type="email" 
                                required 
                                value={email} 
                                onChange={(e) => setEmail(e.target.value)} 
                                placeholder="colleague@acme.com"
                            />
                        </div>
                        <div className="space-y-2">
                            <Label htmlFor="role">Role</Label>
                            <Select value={role} onValueChange={setRole}>
                                <SelectTrigger>
                                    <SelectValue placeholder="Select role" />
                                </SelectTrigger>
                                <SelectContent>
                                    <SelectItem value="manager">Manager (Order Fulfillment)</SelectItem>
                                    <SelectItem value="admin">Admin (Full Access)</SelectItem>
                                </SelectContent>
                            </Select>
                        </div>
                        <Button type="submit" disabled={loading} className="w-full">
                            <Mail className="w-4 h-4 mr-2" />
                            {loading ? 'Sending...' : 'Send Invite'}
                        </Button>
                    </form>
                </CardContent>
            </Card>
        </div>
    );
}
