import { createContext, useCallback, useContext, useEffect, useState } from "react";
import { getMe } from "./auth.js";

// Shape: { user: {id, username} | null, loading: boolean,
//          refresh: () => Promise<void>, setUser: (u) => void }
const CurrentUserContext = createContext({
	user: null,
	loading: true,
	refresh: async () => { },
	setUser: () => { }
});

export function CurrentUserProvider({ children }) {
	const [user, setUser] = useState(null);
	const [loading, setLoading] = useState(true);

	const refresh = useCallback(async () => {
		try {
			const data = await getMe();
			setUser(data?.user ?? null);
		} catch {
			// /auth/me should never throw on 2xx; failure here means network
			// trouble — treat as logged-out so the UI stays usable.
			setUser(null);
		} finally {
			setLoading(false);
		}
	}, []);

	useEffect(() => {
		refresh();
	}, [refresh]);

	return (
		<CurrentUserContext.Provider value={{ user, loading, refresh, setUser }}>
			{children}
		</CurrentUserContext.Provider>
	);
}

export function useCurrentUser() {
	return useContext(CurrentUserContext);
}
