import React, { createContext, useContext } from 'react';
import { useAdminData } from '../useAdminData';

type AdminDataContextValue = ReturnType<typeof useAdminData>;

const AdminDataContext = createContext<AdminDataContextValue | null>(null);

export function AdminDataProvider({ children }: { children: React.ReactNode }) {
  const adminData = useAdminData();
  return (
    <AdminDataContext.Provider value={adminData}>
      {children}
    </AdminDataContext.Provider>
  );
}

export function useSharedAdminData(): AdminDataContextValue {
  const ctx = useContext(AdminDataContext);
  if (!ctx) {
    throw new Error('useSharedAdminData must be used inside <AdminDataProvider>');
  }
  return ctx;
}