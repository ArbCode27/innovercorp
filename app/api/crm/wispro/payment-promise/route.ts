import { NextResponse } from "next/server";

export async function POST() {
  return NextResponse.json(
    { error: "Wispro ya no está conectado a este CRM" },
    { status: 410 },
  );
}
