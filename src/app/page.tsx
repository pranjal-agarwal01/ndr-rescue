import Link from "next/link";

export default function Home() {
  return (
    <main className="home">
      <p className="brandmark" style={{ color: "var(--ink)", fontSize: 20 }}><span>NDR</span>Rescue</p>
      <h1>When a delivery fails, the customer hears from us in minutes, in their language.</h1>
      <p className="lead">
        Dellivery&apos;s NDR desk calls customers from a spreadsheet and reaches about one in three. This pilot messages every customer
        on chat as soon as the courier reports a failed attempt, fixes what can be fixed, and writes the result into the TMS.
      </p>
      <ol>
        <li>The TMS reports a failed delivery. The agent opens a chat in English, Hindi or Tamil, and follows the customer into Hinglish.</li>
        <li>The customer picks a new slot, corrects the address, pays online, or declines. The agent reads it back and waits for a yes.</li>
        <li>The outcome goes to the TMS exactly once. Anything the agent cannot settle goes to a person on the desk.</li>
      </ol>
      <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
        <Link className="btn btn-primary" href="/ops">Open the ops console</Link>
        <Link className="btn" href="/ops/test">Test a chat as the customer</Link>
      </div>
      <p className="small muted">Built for the India AI Open, Round 2 (Forward Deployed Engineer). All shipments and customers here are sandbox test data.</p>
    </main>
  );
}
