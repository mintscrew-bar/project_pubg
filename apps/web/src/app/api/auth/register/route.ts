import { NextRequest, NextResponse } from 'next/server';
import { REFRESH_SESSION_MAX_AGE_SECONDS } from '@nexus/types';

const API_URL = process.env.API_URL || 'http://localhost:4000';

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();

    const backendResponse = await fetch(`${API_URL}/api/auth/register`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    });

    const data = await backendResponse.json();

    if (!backendResponse.ok) {
      return NextResponse.json(data, { status: backendResponse.status });
    }

    // Get the encrypted refresh cookie value from the backend's Set-Cookie header
    const setCookieHeader = backendResponse.headers.get('set-cookie');
    let refreshCookieValue: string | null = null;

    if (setCookieHeader) {
      const match = setCookieHeader.match(/refresh_token=([^;]+)/);
      if (match) {
        refreshCookieValue = match[1];
      }
    }

    const response = NextResponse.json(data);

    // Set the encrypted refresh cookie on the frontend domain
    if (refreshCookieValue) {
      response.cookies.set('refresh_token', refreshCookieValue, {
        httpOnly: true,
        secure: process.env.NODE_ENV === 'production',
        sameSite: 'lax',
        maxAge: REFRESH_SESSION_MAX_AGE_SECONDS,
        path: '/api/auth',
      });
    }

    return response;
  } catch (error) {
    console.error('Register error:', error);
    return NextResponse.json(
      { message: 'Internal server error' },
      { status: 500 }
    );
  }
}
