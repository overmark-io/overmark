import { signOut } from "./api/auth";
export async function restart() {
  try {
    await signOut();
    location.replace("/sign-in");
  } catch {
    location.replace("/sign-in?notice=signed-out");
  }
}
