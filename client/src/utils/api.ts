import axios from 'axios';

const api = axios.create({
  baseURL: '/api',
  withCredentials: true,
});

let refreshing = false;
let queue: Array<{ resolve: () => void; reject: (e: unknown) => void }> = [];

api.interceptors.response.use(
  (res) => res,
  async (err) => {
    const original = err.config;
    if (original.url?.includes('/auth/refresh') || original.url?.includes('/auth/login')) {
      return Promise.reject(err);
    }
    if (err.response?.status === 401 && !original._retry) {
      if (refreshing) {
        return new Promise((resolve, reject) => {
          queue.push({ resolve: () => resolve(api(original)), reject });
        });
      }
      original._retry = true;
      refreshing = true;
      try {
        await axios.post('/api/auth/refresh', {}, { withCredentials: true });
        queue.forEach((cb) => cb.resolve());
        queue = [];
        return api(original);
      } catch (refreshErr) {
        queue.forEach((cb) => cb.reject(refreshErr));
        queue = [];
        // Only a rejected session (401) means "log in again"; a network blip, 429 or 5xx
        // must not throw the user out of the page and lose what they were typing.
        if (!axios.isAxiosError(refreshErr) || refreshErr.response?.status !== 401) {
          return Promise.reject(err);
        }
        // Staff pages also live under /students/:id, so decide by who was logged in.
        const { store } = await import('../store');
        const isStudent = store.getState().auth.user?.role === 'STUDENT'
          || window.location.pathname.startsWith('/student/');
        window.location.href = isStudent ? '/student/login' : '/login';
        return Promise.reject(err);
      } finally {
        refreshing = false;
      }
    }
    return Promise.reject(err);
  },
);

export default api;
