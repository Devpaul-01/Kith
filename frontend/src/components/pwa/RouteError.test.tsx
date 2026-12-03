import '@testing-library/jest-dom/vitest';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { RouteError } from './RouteError';

const reload = vi.fn();
function renderWithError(error: Error, online: boolean) {
  Object.defineProperty(navigator, 'onLine', { configurable: true, value: online });
  const Boom = () => { throw error; };
  const router = createMemoryRouter([{ errorElement: <RouteError />, children: [{ path: '/', element: <Boom /> }] }]);
  return render(<RouterProvider router={router} />);
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  Object.defineProperty(window, 'location', { configurable: true, value: { ...window.location, reload } });
});

describe('<RouteError />', () => {
  const chunk = new TypeError('Failed to fetch dynamically imported module: /assets/LoginPage-abc.js');

  it('offline + missing page code: says so plainly, with no stack trace or "Unexpected Application Error"', () => {
    renderWithError(chunk, false);
    expect(screen.getByRole('alert')).toHaveTextContent(/you’re offline/i);
    expect(screen.queryByText(/Unexpected Application Error/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/dynamically imported/i)).not.toBeInTheDocument();
  });

  it('online + missing page code (a deploy removed it): explains the update and offers Reload', async () => {
    renderWithError(chunk, true);
    expect(screen.getByRole('alert')).toHaveTextContent(/has been updated/i);
    screen.getByRole('button', { name: 'Reload' }).click();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('any other error gets a friendly generic screen (and is still logged)', () => {
    renderWithError(new Error('kaboom'), true);
    expect(screen.getByRole('alert')).toHaveTextContent(/something went wrong/i);
    expect(console.error).toHaveBeenCalledWith('[RouteError]', expect.any(Error));
  });

  it('reloads by itself when the connection returns', () => {
    renderWithError(chunk, false);
    window.dispatchEvent(new Event('online'));
    expect(reload).toHaveBeenCalledTimes(1);
  });
});
