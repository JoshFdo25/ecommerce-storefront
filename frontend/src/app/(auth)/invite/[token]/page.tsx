'use client';

import { useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import { apiClient } from '@/lib/api';
import { toast } from 'sonner';
import { useAuthStore } from '@/store/auth';
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent, CardDescription, CardHeader, CardTitle, CardFooter } from "@/components/ui/card";

export default function InviteAcceptancePage() {
    const params = useParams();
    const router = useRouter();
    const { setAuth } = useAuthStore();
    
    const token = params?.token as string;

    const [firstName, setFirstName] = useState('');
    const [lastName, setLastName] = useState('');
    const [password, setPassword] = useState('');
    const [loading, setLoading] = useState(false);

    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        setLoading(true);

        try {
            const res = await apiClient.post('/auth/accept-invite', {
                token,
                password,
                firstName,
                lastName
            });
            
            // Log the user in on the client side
            setAuth(res.data.user);
            toast.success("Account created successfully!");
            router.push('/dashboard');
        } catch (error: any) {
            toast.error(error.response?.data?.error || "Failed to create account. The link might be expired.");
        } finally {
            setLoading(false);
        }
    };

    if (!token) {
        return <div className="p-8 text-center text-red-500">Invalid invite link.</div>;
    }

    return (
        <Card className="w-full">
            <CardHeader className="space-y-1">
                <CardTitle className="text-2xl text-center">Accept Invitation</CardTitle>
                <CardDescription className="text-center">
                    Set up your staff account profile and password
                </CardDescription>
            </CardHeader>
            <CardContent>
                <form onSubmit={handleSubmit} className="space-y-4">
                    <div className="grid grid-cols-2 gap-4">
                        <div className="space-y-2">
                            <Label htmlFor="firstName">First name</Label>
                            <Input 
                                id="firstName" 
                                placeholder="Jane" 
                                required 
                                value={firstName}
                                onChange={e => setFirstName(e.target.value)}
                            />
                        </div>
                        <div className="space-y-2">
                            <Label htmlFor="lastName">Last name</Label>
                            <Input 
                                id="lastName" 
                                placeholder="Doe" 
                                required 
                                value={lastName}
                                onChange={e => setLastName(e.target.value)}
                            />
                        </div>
                    </div>
                    <div className="space-y-2">
                        <Label htmlFor="password">Password</Label>
                        <Input 
                            id="password" 
                            type="password" 
                            required 
                            value={password}
                            onChange={e => setPassword(e.target.value)}
                        />
                        <p className="text-xs text-muted-foreground mt-1">
                            Must be at least 8 characters long and contain uppercase, lowercase, numbers, and special characters.
                        </p>
                    </div>
                    <Button type="submit" className="w-full" disabled={loading}>
                        {loading ? 'Creating account...' : 'Create Account'}
                    </Button>
                </form>
            </CardContent>
        </Card>
    );
}
