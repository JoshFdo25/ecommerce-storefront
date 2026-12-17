import { clsx, type ClassValue } from "clsx"
import { twMerge } from "tailwind-merge"

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}

const CONFIGURED_STORE_CURRENCY = (process.env.NEXT_PUBLIC_STORE_CURRENCY || 'USD').trim().toUpperCase();

export function getDefaultStoreCurrency(): string {
  return /^[A-Z]{3}$/.test(CONFIGURED_STORE_CURRENCY) ? CONFIGURED_STORE_CURRENCY : 'USD';
}

export function formatCurrency(amountInCents: number, currency: string = getDefaultStoreCurrency()) {
  const fallback = getDefaultStoreCurrency();
  const normalizedCurrency = /^[a-zA-Z]{3}$/.test(currency) ? currency.toUpperCase() : fallback;
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: normalizedCurrency,
  }).format(amountInCents / 100);
}
