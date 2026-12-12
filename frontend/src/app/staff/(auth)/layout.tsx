'use client';

import Link from "next/link";
import { ArrowLeft, ShieldCheck, KeyRound, Clock, Activity } from "lucide-react";

export default function StaffAuthLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <div className="flex min-h-screen w-full">
      {/* Left Pane - Staff Portal Branding (Desktop only) */}
      <div className="hidden lg:flex w-1/2 relative bg-zinc-950 text-white flex-col justify-between p-12 border-r border-border/20 overflow-hidden">
        {/* Subtle background glow */}
        <div className="absolute -top-32 -left-32 w-96 h-96 bg-amber-500/10 rounded-full blur-3xl pointer-events-none" />
        <div className="absolute -bottom-32 -right-32 w-96 h-96 bg-primary/10 rounded-full blur-3xl pointer-events-none" />

        <div className="relative z-10 flex items-center gap-2.5">
          <div className="w-10 h-10 rounded-xl bg-white text-zinc-950 flex items-center justify-center font-bold text-lg shadow-sm">
            S
          </div>
          <div>
            <h1 className="text-lg font-bold tracking-tight">Storefront</h1>
            <p className="text-xs text-zinc-400 font-mono">STAFF CONTROL PLANE</p>
          </div>
        </div>

        <div className="relative z-10 space-y-6 max-w-lg">
          <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-amber-500/10 border border-amber-500/20 text-amber-400 text-xs font-medium">
            <ShieldCheck className="w-3.5 h-3.5" />
            Internal Management & Operations
          </div>
          <h2 className="text-3xl font-bold tracking-tight text-white leading-tight">
            Unified Back-Office Management for Managers & Administrators
          </h2>
          <p className="text-zinc-400 text-sm leading-relaxed">
            Secure, role-based control center for catalog inventory, customer management, order fulfillment, and system auditing.
          </p>

          <div className="grid grid-cols-2 gap-4 pt-4 border-t border-zinc-800/80">
            <div className="flex items-start gap-3">
              <KeyRound className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
              <div>
                <p className="text-xs font-semibold text-zinc-200">Role-Based Access</p>
                <p className="text-[11px] text-zinc-400">Restricted privilege zones</p>
              </div>
            </div>
            <div className="flex items-start gap-3">
              <Clock className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
              <div>
                <p className="text-xs font-semibold text-zinc-200">Dual Token Lifecycles</p>
                <p className="text-[11px] text-zinc-400">Encrypted rotating sessions</p>
              </div>
            </div>
            <div className="flex items-start gap-3">
              <Activity className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
              <div>
                <p className="text-xs font-semibold text-zinc-200">Real-Time Metrics</p>
                <p className="text-[11px] text-zinc-400">Live order & inventory flow</p>
              </div>
            </div>
            <div className="flex items-start gap-3">
              <ShieldCheck className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
              <div>
                <p className="text-xs font-semibold text-zinc-200">Cross-Role Protection</p>
                <p className="text-[11px] text-zinc-400">Zero consumer cart pollution</p>
              </div>
            </div>
          </div>
        </div>

        <div className="relative z-10 text-xs text-zinc-400">
          Authorized personnel only &bull; All administrative access is audited
        </div>
      </div>

      {/* Right Pane - Auth Form Container */}
      <div className="w-full lg:w-1/2 relative flex flex-col justify-center bg-background min-h-screen">
        <Link
          href="/"
          className="absolute top-6 left-6 flex items-center gap-2 text-sm text-muted-foreground hover:text-foreground transition-colors"
        >
          <ArrowLeft className="w-4 h-4" />
          Back to Store
        </Link>

        <div className="w-full max-w-md mx-auto p-8">
          {children}
        </div>
      </div>
    </div>
  );
}
