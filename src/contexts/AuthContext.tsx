import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import type {
  AuthUser,
  BootstrapAdminInput,
  LoginInput,
  SupportedLang,
  UserRole,
} from '../../shared/schemas.ts';
import i18n, { setAppLanguage } from '../i18n/index.ts';
import { ApiError, apiRequest } from '../lib/api.ts';

interface AuthContextValue {
  user: AuthUser | null;
  isLoading: boolean;
  isPreviewMode: boolean;
  isTemporarilyOffline: boolean;
  isOffline: boolean;
  login: (input: LoginInput) => Promise<AuthUser>;
  bootstrapAdmin: (input: BootstrapAdminInput) => Promise<AuthUser>;
  logout: () => Promise<void>;
  switchLanguage: (lang: SupportedLang) => Promise<void>;
  enterPreview: (role: UserRole) => void;
  updateCurrentUser: (user: AuthUser) => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

const AUTH_QUERY_KEY = ['auth', 'me'] as const;

function buildPreviewUser(role: UserRole, lang: SupportedLang): AuthUser {
  const profiles: Record<UserRole, { username: string; email: string; fullName: string }> = {
    admin: {
      username: 'admin.preview',
      email: 'admin@schoolhub.local',
      fullName: lang === 'ar' ? 'ليلى المنصور' : 'Layla Al-Mansoor',
    },
    teacher: {
      username: 't.kareem',
      email: 'kareem@schoolhub.local',
      fullName: lang === 'ar' ? 'أ. كريم حداد' : 'Mr. Kareem Haddad',
    },
    student: {
      username: 's.nour',
      email: 'nour@schoolhub.local',
      fullName: lang === 'ar' ? 'نور العلي' : 'Nour Al-Ali',
    },
    parent: {
      username: 'p.salma',
      email: 'salma@schoolhub.local',
      fullName: lang === 'ar' ? 'سلمى الراشد' : 'Salma Al-Rashed',
    },
  };

  const profile = profiles[role];
  return {
    id: `00000000-0000-4000-8000-00000000000${role === 'admin' ? '1' : role === 'teacher' ? '2' : role === 'student' ? '3' : '4'}`,
    username: profile.username,
    email: profile.email,
    fullName: profile.fullName,
    role,
    preferredLang: lang,
    isActive: true,
    createdAt: new Date().toISOString(),
  };
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  const [previewUser, setPreviewUser] = useState<AuthUser | null>(null);

  const [isTemporarilyOffline, setIsTemporarilyOffline] = useState<boolean>(() =>
    typeof navigator !== 'undefined' && typeof navigator.onLine === 'boolean'
      ? !navigator.onLine
      : false,
  );

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handleOnline = () => {
      setIsTemporarilyOffline(false);
      void queryClient.invalidateQueries({ queryKey: AUTH_QUERY_KEY });
    };
    const handleOffline = () => {
      setIsTemporarilyOffline(true);
    };
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, [queryClient]);

  const meQuery = useQuery<AuthUser | null>({
    queryKey: AUTH_QUERY_KEY,
    queryFn: async () => {
      try {
        const res = await apiRequest<{ user: AuthUser }>('/api/auth/me');
        setIsTemporarilyOffline(false);
        return res.user;
      } catch (error) {
        if (error instanceof ApiError && error.status === 401) {
          setIsTemporarilyOffline(false);
          return null;
        }
        // Network connectivity error or fetch rejection when offline
        if (
          error instanceof TypeError ||
          (error instanceof Error &&
            (error.message.includes('fetch') ||
              error.message.includes('network') ||
              error.message.includes('Failed to fetch') ||
              error.message.includes('Network')))
        ) {
          setIsTemporarilyOffline(true);
          // Return cached query data if present during temporary offline state, else null
          const cached = queryClient.getQueryData<AuthUser | null>(AUTH_QUERY_KEY);
          return cached ?? null;
        }
        throw error;
      }
    },
    retry: false,
    staleTime: 60_000,
    enabled: previewUser === null,
  });

  useEffect(() => {
    const userLang = meQuery.data?.preferredLang;
    if (!previewUser && (userLang === 'ar' || userLang === 'en')) {
      setAppLanguage(userLang);
    }
  }, [meQuery.data?.preferredLang, previewUser]);

  const loginMutation = useMutation({
    mutationFn: async (input: LoginInput) => {
      const res = await apiRequest<{ user: AuthUser }>('/api/auth/login', {
        method: 'POST',
        body: input,
      });
      return res.user;
    },
    onSuccess: (user) => {
      setPreviewUser(null);
      queryClient.setQueryData(AUTH_QUERY_KEY, user);
      setAppLanguage(user.preferredLang);
    },
  });

  const bootstrapMutation = useMutation({
    mutationFn: async (input: BootstrapAdminInput) => {
      const res = await apiRequest<{ user: AuthUser }>('/api/auth/bootstrap-admin', {
        method: 'POST',
        body: input,
      });
      return res.user;
    },
    onSuccess: (user) => {
      setPreviewUser(null);
      queryClient.setQueryData(AUTH_QUERY_KEY, user);
      void queryClient.invalidateQueries({ queryKey: ['auth', 'setup-status'] });
    },
  });

  const logoutMutation = useMutation({
    mutationFn: async () => {
      if (previewUser) {
        return;
      }
      await apiRequest<{ ok: boolean }>('/api/auth/logout', { method: 'POST' });
    },
    onSuccess: () => {
      setPreviewUser(null);
      queryClient.setQueryData(AUTH_QUERY_KEY, null);
      queryClient.clear();
    },
  });

  const langMutation = useMutation({
    mutationFn: async (preferredLang: SupportedLang) => {
      const res = await apiRequest<{ user: AuthUser }>('/api/auth/preferences', {
        method: 'PATCH',
        body: { preferredLang },
      });
      return res.user;
    },
    onSuccess: (user) => {
      queryClient.setQueryData(AUTH_QUERY_KEY, user);
    },
  });

  const enterPreview = (role: UserRole): void => {
    const currentLang: SupportedLang = i18n.language === 'ar' ? 'ar' : 'en';
    setPreviewUser(buildPreviewUser(role, currentLang));
  };

  const switchLanguage = async (lang: SupportedLang): Promise<void> => {
    setAppLanguage(lang);
    if (previewUser) {
      setPreviewUser({ ...previewUser, preferredLang: lang });
      return;
    }
    if (meQuery.data && !meQuery.data.forcePasswordChange) {
      await langMutation.mutateAsync(lang);
    }
  };

  const updateCurrentUser = (nextUser: AuthUser): void => {
    if (previewUser) {
      setPreviewUser(nextUser);
    } else {
      queryClient.setQueryData(AUTH_QUERY_KEY, nextUser);
    }
    if (nextUser.preferredLang === 'ar' || nextUser.preferredLang === 'en') {
      setAppLanguage(nextUser.preferredLang);
    }
  };

  return (
    <AuthContext.Provider
      value={{
        user: previewUser ?? meQuery.data ?? null,
        isLoading: previewUser === null && meQuery.isLoading,
        isPreviewMode: previewUser !== null,
        isTemporarilyOffline,
        isOffline: isTemporarilyOffline,
        login: (input) => loginMutation.mutateAsync(input),
        bootstrapAdmin: (input) => bootstrapMutation.mutateAsync(input),
        logout: () => logoutMutation.mutateAsync(),
        switchLanguage,
        enterPreview,
        updateCurrentUser,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used within AuthProvider');
  }
  return ctx;
}
