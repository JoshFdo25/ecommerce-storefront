'use client';

import { useState, useMemo, useEffect } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import * as z from 'zod';
import { useCartStore } from '@/store/cart';
import { useAuthStore } from '@/store/auth';
import { useStaffAuthStore } from '@/store/staffAuth';
import { formatCurrency, getDefaultStoreCurrency } from '@/lib/utils';
import { ISO_COUNTRIES } from '@/lib/countries';
import { Button } from '@/components/ui/button';
import { FloatingInput } from '@/components/ui/floating-input';
import { FloatingSelect } from '@/components/ui/floating-select';
import { Label } from '@/components/ui/label';
import {
  Loader2,
  Minus,
  Plus,
  Trash2,
  ShieldCheck,
  ArrowRight,
  ArrowLeft,
  Clock,
  AlertCircle,
} from 'lucide-react';
import { apiClient } from '@/lib/api';
import { loadStripe } from '@stripe/stripe-js';
import { Elements, PaymentElement, useStripe, useElements } from '@stripe/react-stripe-js';
import { toast } from 'sonner';
import { useRouter } from 'next/navigation';
import Image from 'next/image';

const stripePublishableKey = process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY?.trim();
const stripePromise = stripePublishableKey ? loadStripe(stripePublishableKey) : null;

const shippingSchema = z.object({
  email: z.string().email('Invalid email address'),
  firstName: z.string().trim().min(1, 'First name is required').max(100),
  lastName: z.string().trim().min(1, 'Last name is required').max(100),
  mobile: z.string().trim().min(7, 'Valid mobile number is required').max(30),
  addressLine1: z.string().trim().min(3, 'Address is required').max(255),
  addressLine2: z.string().trim().max(255).optional(),
  city: z.string().trim().min(1, 'City is required').max(100),
  state: z.string().trim().min(1, 'State / Province is required').max(100),
  postalCode: z.string().trim().min(3, 'Postal code is required').max(20),
  country: z.string().trim().toUpperCase().regex(/^[A-Z]{2}$/, 'Please select a country'),
  saveInfo: z.boolean().optional(),
});

type ShippingFormValues = z.infer<typeof shippingSchema>;

function formatCountdown(seconds: number): string {
  const clamped = Math.max(0, seconds);
  const mins = Math.floor(clamped / 60);
  const secs = clamped % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export default function CheckoutPage() {
  const {
    items,
    getGuestSessionId,
    fetchCart,
    updateQuantity,
    flushPendingUpdates,
    removeFromCart,
  } = useCartStore();
  const { isAuthenticated } = useAuthStore();
  const { staff, isAuthenticated: isStaffAuthenticated } = useStaffAuthStore();
  const router = useRouter();

  const [clientSecret, setClientSecret] = useState<string | null>(null);
  const [orderId, setOrderId] = useState<string | null>(null);
  const [serverTotalAmount, setServerTotalAmount] = useState<number | null>(null);
  const [serverCurrency, setServerCurrency] = useState<string>(() => getDefaultStoreCurrency().toLowerCase());
  const [expiresAt, setExpiresAt] = useState<string | null>(null);
  const [secondsRemaining, setSecondsRemaining] = useState<number | null>(null);
  const [priceUpdatedNotice, setPriceUpdatedNotice] = useState(false);
  const [submittedEmail, setSubmittedEmail] = useState<string>('');
  const [isInitializing, setIsInitializing] = useState(false);
  const [isCancelling, setIsCancelling] = useState(false);

  const [savedAddresses, setSavedAddresses] = useState<any[]>([]);
  const [selectedAddressId, setSelectedAddressId] = useState<string | null>(null);

  useEffect(() => {
    fetchCart();
  }, [fetchCart]);

  // Live reservation countdown timer (M1)
  useEffect(() => {
    if (!clientSecret || !expiresAt) {
      setSecondsRemaining(null);
      return;
    }

    const expiresAtMs = new Date(expiresAt).getTime();
    if (!Number.isFinite(expiresAtMs)) {
      setSecondsRemaining(null);
      return;
    }

    const tick = () => {
      const remaining = Math.max(0, Math.floor((expiresAtMs - Date.now()) / 1000));
      setSecondsRemaining(remaining);
      if (remaining === 0) {
        toast.warning('Reservation expired', {
          description: 'Your checkout hold expired. Please review your details and continue to payment again.',
        });
        setClientSecret(null);
        setOrderId(null);
        setExpiresAt(null);
        setServerTotalAmount(null);
        setServerCurrency(getDefaultStoreCurrency().toLowerCase());
        fetchCart();
      }
    };

    tick();
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [clientSecret, expiresAt, fetchCart]);

  const subtotal = useMemo(() => items.reduce((acc, item) => acc + item.price * item.quantity, 0), [items]);

  const { register, handleSubmit, formState: { errors }, reset } = useForm<ShippingFormValues>({
    resolver: zodResolver(shippingSchema),
    defaultValues: {
      email: '',
      firstName: '',
      lastName: '',
      mobile: '',
      addressLine1: '',
      addressLine2: '',
      city: '',
      state: '',
      postalCode: '',
      country: 'US',
      saveInfo: false,
    },
  });

  useEffect(() => {
    if (isAuthenticated) {
      apiClient.get('/profile').then((res) => {
        const p = res.data;
        if (p.shippingAddress && Array.isArray(p.shippingAddress) && p.shippingAddress.length > 0) {
          setSavedAddresses(p.shippingAddress);
          const defaultAddr = p.shippingAddress.find((a: any) => a.isDefault) || p.shippingAddress[0];
          setSelectedAddressId(defaultAddr.id);
          reset({
            email: p.email || '',
            firstName: defaultAddr.firstName || p.firstName || '',
            lastName: defaultAddr.lastName || p.lastName || '',
            mobile: defaultAddr.mobile || p.phone || '',
            addressLine1: defaultAddr.addressLine1 || '',
            addressLine2: defaultAddr.addressLine2 || '',
            city: defaultAddr.city || '',
            state: defaultAddr.state || '',
            postalCode: defaultAddr.postalCode || '',
            country: defaultAddr.country || 'US',
            saveInfo: false,
          });
        } else {
          reset({
            email: p.email || '',
            firstName: p.firstName || '',
            lastName: p.lastName || '',
            mobile: p.phone || '',
            addressLine1: '',
            addressLine2: '',
            city: '',
            state: '',
            postalCode: '',
            country: 'US',
            saveInfo: false,
          });
        }
      }).catch(console.error);
    }
  }, [isAuthenticated, reset]);

  const handleAddressSelect = (id: string) => {
    if (id === 'new') {
      setSelectedAddressId('new');
      reset((prev) => ({
        email: prev.email,
        firstName: '',
        lastName: '',
        mobile: '',
        addressLine1: '',
        addressLine2: '',
        city: '',
        state: '',
        postalCode: '',
        country: 'US',
        saveInfo: true,
      }));
      return;
    }

    const addr = savedAddresses.find((a) => a.id === id);
    if (addr) {
      setSelectedAddressId(id);
      reset((prev) => ({
        email: prev.email,
        firstName: addr.firstName || '',
        lastName: addr.lastName || '',
        mobile: addr.mobile || '',
        addressLine1: addr.addressLine1 || '',
        addressLine2: addr.addressLine2 || '',
        city: addr.city || '',
        state: addr.state || '',
        postalCode: addr.postalCode || '',
        country: addr.country || 'US',
        saveInfo: false,
      }));
    }
  };

  const onSubmitShipping = async (data: ShippingFormValues) => {
    setIsInitializing(true);
    try {
      // M5: Flush any pending 500ms debounced cart quantity updates before locking checkout inventory
      await flushPendingUpdates();

      const sessionId = getGuestSessionId();
      const shippingPayload = {
        ...data,
        addressLine2: data.addressLine2?.trim() ? data.addressLine2.trim() : null,
      };
      const res = await apiClient.post(
        '/checkout',
        {
          shippingAddress: shippingPayload,
          guestSessionId: sessionId || undefined,
        },
        {
          headers: {
            'X-Checkout-Mode': isAuthenticated ? 'authenticated' : 'guest',
          },
        }
      );

      const latestItems = useCartStore.getState().items;
      const latestSubtotal = latestItems.reduce((acc, item) => acc + item.price * item.quantity, 0);
      const confirmedTotal = typeof res.data.totalAmount === 'number' ? res.data.totalAmount : latestSubtotal;

      if (confirmedTotal !== latestSubtotal) {
        setPriceUpdatedNotice(true);
        fetchCart();
      } else {
        setPriceUpdatedNotice(false);
      }

      setServerTotalAmount(confirmedTotal);
      setServerCurrency(
        typeof res.data.currency === 'string' && res.data.currency.trim()
          ? res.data.currency.trim().toLowerCase()
          : getDefaultStoreCurrency().toLowerCase()
      );
      setExpiresAt(res.data.expiresAt || null);
      setClientSecret(res.data.clientSecret);
      setOrderId(res.data.orderId);
      setSubmittedEmail(data.email);
    } catch (error: any) {
      toast.error('Failed to initialize checkout', {
        description: error.response?.data?.error || 'Please try again',
      });
    } finally {
      setIsInitializing(false);
    }
  };

  // M1: Cleanly cancel active reservation & PaymentIntent so shopper can edit shipping/cart without self-lock
  const handleEditDetails = async () => {
    if (!orderId) {
      setClientSecret(null);
      return;
    }
    setIsCancelling(true);
    try {
      const sessionId = getGuestSessionId();
      await apiClient.post(
        `/checkout/${orderId}/cancel`,
        {
          guestSessionId: sessionId || undefined,
        },
        {
          headers: {
            'X-Checkout-Mode': isAuthenticated ? 'authenticated' : 'guest',
          },
        }
      );
      setClientSecret(null);
      setOrderId(null);
      setExpiresAt(null);
      setServerTotalAmount(null);
      setServerCurrency(getDefaultStoreCurrency().toLowerCase());
      setPriceUpdatedNotice(false);
      await fetchCart();
    } catch (error: any) {
      toast.error('Unable to release checkout session', {
        description: error.response?.data?.error || 'Please try again',
      });
    } finally {
      setIsCancelling(false);
    }
  };

  if (isStaffAuthenticated) {
    return (
      <div className="container mx-auto px-4 py-20 max-w-lg text-center">
        <div className="w-16 h-16 bg-amber-100 text-amber-700 rounded-2xl flex items-center justify-center mx-auto mb-6 shadow-sm border border-amber-200">
          <ShieldCheck className="w-8 h-8" />
        </div>
        <h1 className="text-2xl font-bold text-neutral-900 mb-3">Staff Preview Mode</h1>
        <p className="text-neutral-600 mb-8 leading-relaxed">
          You are currently logged in with a <strong className="font-semibold text-neutral-800">Staff Account ({staff?.role})</strong>.
          Staff accounts cannot hold consumer carts or place orders.
        </p>
        <div className="flex flex-col sm:flex-row gap-3 justify-center">
          <Button onClick={() => router.push('/staff')} className="gap-2 bg-neutral-900 hover:bg-neutral-800 text-white">
            Return to Staff Portal <ArrowRight className="w-4 h-4" />
          </Button>
          <Button variant="outline" onClick={() => router.push('/')}>
            Browse Storefront
          </Button>
        </div>
      </div>
    );
  }

  if (items.length === 0 && !clientSecret) {
    return (
      <div className="container mx-auto px-4 py-16 text-center">
        <h1 className="text-3xl font-bold mb-4">Checkout</h1>
        <p className="text-neutral-500 mb-8">Your cart is empty.</p>
        <Button onClick={() => router.push('/')}>Continue Shopping</Button>
      </div>
    );
  }

  const displayedTotal = clientSecret && serverTotalAmount !== null ? serverTotalAmount : subtotal;

  return (
    <div className="container mx-auto px-4 py-12 max-w-6xl">
      <h1 className="text-3xl font-bold mb-10">Secure Checkout</h1>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-12 lg:gap-16">
        {/* Left Column: Order Summary */}
        <div className="lg:col-span-7 lg:order-1 order-2">
          <div className="bg-neutral-50 p-8 rounded-2xl shadow-sm border sticky top-24">
            <h2 className="text-xl font-semibold mb-6">Order Summary</h2>
            <div className="space-y-4 mb-6 max-h-[400px] overflow-y-auto custom-scrollbar pr-2">
              {items.map((item) => (
                <div key={item.product_id} className="flex gap-4 text-sm py-3 border-b last:border-0 border-neutral-100">
                  <div className="relative w-16 h-16 sm:w-12 sm:h-12 bg-white rounded-md border flex items-center justify-center shrink-0 overflow-visible">
                    <div className="w-full h-full rounded-md overflow-hidden flex items-center justify-center bg-neutral-50 relative">
                      {item.images && item.images.length > 0 ? (
                        <Image
                          src={item.images[0]}
                          alt={item.name}
                          fill
                          className="object-cover"
                          sizes="(max-width: 640px) 64px, 48px"
                        />
                      ) : (
                        <span className="text-neutral-400 text-[10px]">No Image</span>
                      )}
                    </div>
                    {clientSecret && (
                      <span className="absolute -top-2 -right-2 w-5 h-5 bg-neutral-500 text-white rounded-full text-[10px] flex items-center justify-center font-bold z-10">
                        {item.quantity}
                      </span>
                    )}
                  </div>

                  <div className="flex flex-1 flex-col justify-between gap-2">
                    <div className="flex justify-between items-start gap-2">
                      <span className="font-medium line-clamp-2 text-neutral-800">{item.name}</span>
                      <span className="font-semibold text-neutral-900 whitespace-nowrap shrink-0">
                        {formatCurrency(item.price * item.quantity, serverCurrency)}
                      </span>
                    </div>

                    {!clientSecret && (
                      <div className="flex items-center justify-end gap-3 mt-auto">
                        <div className="flex items-center border rounded-md h-7 bg-white">
                          <button
                            type="button"
                            className="px-2 hover:bg-neutral-100 disabled:opacity-50 transition-colors"
                            onClick={() =>
                              item.quantity > 1
                                ? updateQuantity(item.product_id, item.quantity - 1)
                                : removeFromCart(item.product_id)
                            }
                          >
                            <Minus className="w-3 h-3" />
                          </button>
                          <span className="px-2 text-xs font-medium w-6 text-center select-none">{item.quantity}</span>
                          <button
                            type="button"
                            className="px-2 hover:bg-neutral-100 disabled:opacity-50 transition-colors"
                            disabled={
                              item.quantity >=
                              (item.max_per_order != null
                                ? Math.min(item.stock_quantity, item.max_per_order)
                                : item.stock_quantity)
                            }
                            onClick={() => updateQuantity(item.product_id, item.quantity + 1)}
                          >
                            <Plus className="w-3 h-3" />
                          </button>
                        </div>
                        <button
                          type="button"
                          className="text-neutral-400 hover:text-red-500 p-1 transition-colors"
                          onClick={() => removeFromCart(item.product_id)}
                          title="Remove item"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              ))}
            </div>

            <div className="border-t border-neutral-200 pt-4 space-y-3">
              {priceUpdatedNotice && (
                <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
                  Catalog prices were updated since you added items to your cart. The total below reflects the confirmed server price.
                </div>
              )}
              <div className="flex justify-between text-neutral-500">
                <span>Subtotal</span>
                <span>{formatCurrency(displayedTotal, serverCurrency)}</span>
              </div>
              <div className="flex justify-between text-neutral-500">
                <span>Shipping</span>
                <span>Free</span>
              </div>
              <div className="flex justify-between text-lg font-bold text-black pt-4 border-t border-neutral-200">
                <span>Total</span>
                <span>{formatCurrency(displayedTotal, serverCurrency)}</span>
              </div>
            </div>
          </div>
        </div>

        {/* Right Column: Forms */}
        <div className="lg:col-span-5 lg:order-2 order-1">
          {!clientSecret ? (
            <div className="bg-white p-8 rounded-2xl shadow-sm border">
              <h2 className="text-xl font-semibold mb-6">Shipping Details</h2>

              {savedAddresses.length > 0 && (
                <div className="mb-8 space-y-3">
                  <Label className="text-neutral-500">Select a saved address</Label>
                  <div className="grid grid-cols-1 gap-3">
                    {savedAddresses.map((addr) => (
                      <div
                        key={addr.id}
                        onClick={() => handleAddressSelect(addr.id)}
                        className={`p-4 rounded-lg border-2 cursor-pointer transition-all ${
                          selectedAddressId === addr.id
                            ? 'border-black bg-neutral-50'
                            : 'border-neutral-200 hover:border-neutral-300'
                        }`}
                      >
                        <div className="flex justify-between items-center mb-1">
                          <span className="font-semibold">{addr.label}</span>
                          {selectedAddressId === addr.id && <div className="w-4 h-4 bg-black rounded-full" />}
                        </div>
                        <p className="text-sm text-neutral-600">{addr.firstName} {addr.lastName}</p>
                        <p className="text-sm text-neutral-600">
                          {addr.addressLine1}
                          {addr.addressLine2 ? `, ${addr.addressLine2}` : ''}, {addr.city}
                        </p>
                      </div>
                    ))}
                    <div
                      onClick={() => handleAddressSelect('new')}
                      className={`p-4 rounded-lg border-2 cursor-pointer transition-all flex items-center gap-2 ${
                        selectedAddressId === 'new'
                          ? 'border-black bg-neutral-50'
                          : 'border-neutral-200 hover:border-neutral-300 text-neutral-500'
                      }`}
                    >
                      <Plus className="w-4 h-4" />
                      <span className="font-medium">Use a new address</span>
                    </div>
                  </div>
                </div>
              )}

              <form onSubmit={handleSubmit(onSubmitShipping)} className="space-y-4">
                <div className="space-y-1">
                  <FloatingInput
                    id="email"
                    label="Email Address *"
                    type="email"
                    {...register('email')}
                    readOnly={isAuthenticated}
                    className={isAuthenticated ? 'bg-neutral-100 text-neutral-500' : ''}
                  />
                  {errors.email && <p className="text-sm text-red-500">{errors.email.message}</p>}
                </div>

                <div className="grid grid-cols-2 gap-4">
                  <div className="space-y-1">
                    <FloatingInput id="firstName" label="First Name" {...register('firstName')} />
                    {errors.firstName && <p className="text-sm text-red-500">{errors.firstName.message}</p>}
                  </div>
                  <div className="space-y-1">
                    <FloatingInput id="lastName" label="Last Name" {...register('lastName')} />
                    {errors.lastName && <p className="text-sm text-red-500">{errors.lastName.message}</p>}
                  </div>
                </div>

                <div className="space-y-1">
                  <FloatingInput id="mobile" label="Mobile Number" {...register('mobile')} />
                  {errors.mobile && <p className="text-sm text-red-500">{errors.mobile.message}</p>}
                </div>

                <div className="space-y-1">
                  <FloatingInput id="addressLine1" label="Address Line 1" {...register('addressLine1')} />
                  {errors.addressLine1 && <p className="text-sm text-red-500">{errors.addressLine1.message}</p>}
                </div>

                <div className="space-y-1">
                  <FloatingInput id="addressLine2" label="Apartment, suite, etc. (Optional)" {...register('addressLine2')} />
                  {errors.addressLine2 && <p className="text-sm text-red-500">{errors.addressLine2.message}</p>}
                </div>

                <div className="grid grid-cols-2 gap-4">
                  <div className="space-y-1">
                    <FloatingInput id="city" label="City" {...register('city')} />
                    {errors.city && <p className="text-sm text-red-500">{errors.city.message}</p>}
                  </div>
                  <div className="space-y-1">
                    <FloatingInput id="state" label="State / Province" {...register('state')} />
                    {errors.state && <p className="text-sm text-red-500">{errors.state.message}</p>}
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-4">
                  <div className="space-y-1">
                    <FloatingInput id="postalCode" label="Postal Code" {...register('postalCode')} />
                    {errors.postalCode && <p className="text-sm text-red-500">{errors.postalCode.message}</p>}
                  </div>
                  <div className="space-y-1">
                    <FloatingSelect id="country" label="Country" {...register('country')}>
                      {ISO_COUNTRIES.map((c) => (
                        <option key={c.code} value={c.code}>
                          {c.name} ({c.code})
                        </option>
                      ))}
                    </FloatingSelect>
                    {errors.country && <p className="text-sm text-red-500">{errors.country.message}</p>}
                  </div>
                </div>

                {isAuthenticated && (
                  <div className="flex items-center space-x-2 pt-2">
                    <input
                      type="checkbox"
                      id="saveInfo"
                      {...register('saveInfo')}
                      className="w-4 h-4 rounded border-neutral-300 text-black focus:ring-black"
                    />
                    <Label
                      htmlFor="saveInfo"
                      className="cursor-pointer text-sm font-medium leading-none peer-disabled:cursor-not-allowed peer-disabled:opacity-70"
                    >
                      Save this information to my profile for next time
                    </Label>
                  </div>
                )}

                <Button type="submit" size="lg" className="w-full mt-6" disabled={isInitializing}>
                  {isInitializing ? <Loader2 className="animate-spin w-5 h-5 mr-2" /> : null}
                  Continue to Payment
                </Button>
              </form>
            </div>
          ) : !stripePromise ? (
            <div className="bg-white p-8 rounded-2xl shadow-sm border text-sm text-destructive">
              Payment gateway is not configured. Please contact store support.
            </div>
          ) : (
            <div className="bg-white p-8 rounded-2xl shadow-sm border">
              <div className="flex items-center justify-between gap-3 mb-4">
                <h2 className="text-xl font-semibold">Payment</h2>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={handleEditDetails}
                  disabled={isCancelling}
                  className="text-xs text-neutral-600 hover:text-black gap-1"
                >
                  {isCancelling ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <ArrowLeft className="w-3.5 h-3.5" />
                  )}
                  Edit Shipping / Cart
                </Button>
              </div>

              {secondsRemaining !== null && (
                <div
                  className={`mb-5 flex items-center gap-2 rounded-lg border px-3 py-2 text-xs ${
                    secondsRemaining <= 120
                      ? 'border-amber-300 bg-amber-50 text-amber-800'
                      : 'border-neutral-200 bg-neutral-50 text-neutral-600'
                  }`}
                >
                  <Clock className="w-3.5 h-3.5 shrink-0" />
                  <span>
                    Items reserved for <strong className="font-mono">{formatCountdown(secondsRemaining)}</strong>. Complete payment before the timer expires.
                  </span>
                </div>
              )}

              <Elements
                stripe={stripePromise}
                options={{
                  clientSecret,
                  appearance: {
                    theme: 'stripe',
                    variables: { colorPrimary: '#000000', borderRadius: '8px' },
                  },
                }}
              >
                <CheckoutForm email={submittedEmail} amountCents={displayedTotal} currency={serverCurrency} />
              </Elements>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

// Separate component to use Stripe hooks
function CheckoutForm({
  email,
  amountCents,
  currency,
}: {
  email: string;
  amountCents: number;
  currency: string;
}) {
  const stripe = useStripe();
  const elements = useElements();
  const [isProcessing, setIsProcessing] = useState(false);
  const [isElementReady, setIsElementReady] = useState(false);
  const [paymentError, setPaymentError] = useState<string | null>(null);

  const handlePayment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!stripe || !elements || !isElementReady) return;

    setIsProcessing(true);
    setPaymentError(null);

    const return_url = `${window.location.origin}/checkout/success?email=${encodeURIComponent(email)}`;

    const { error } = await stripe.confirmPayment({
      elements,
      confirmParams: {
        return_url,
      },
    });

    if (error) {
      const msg =
        error.type === 'card_error' || error.type === 'validation_error'
          ? error.message || 'Please check your payment details and try again.'
          : 'An unexpected error occurred while confirming payment. Please try again.';
      setPaymentError(msg);
      toast.error('Payment failed', { description: msg });
      setIsProcessing(false);
    }
  };

  return (
    <form onSubmit={handlePayment} className="space-y-6">
      {!isElementReady && (
        <div className="flex items-center gap-2 rounded-lg border border-neutral-200 bg-neutral-50 px-3 py-3 text-xs text-neutral-500">
          <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
          <span>Loading secure Stripe payment form...</span>
        </div>
      )}
      <PaymentElement onReady={() => setIsElementReady(true)} />
      {paymentError && (
        <div className="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700">
          <AlertCircle className="w-4 h-4 mt-0.5 shrink-0" />
          <span>{paymentError}</span>
        </div>
      )}
      <Button
        type="submit"
        size="lg"
        className="w-full"
        disabled={!stripe || !isElementReady || isProcessing}
      >
        {isProcessing ? <Loader2 className="animate-spin w-5 h-5 mr-2" /> : null}
        Pay {formatCurrency(amountCents, currency)}
      </Button>
    </form>
  );
}
