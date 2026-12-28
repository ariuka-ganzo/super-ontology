# Sharing (v0.8)

**Share** (top bar) lets other people open your dashboards and Explore in a web browser, straight from your computer. Nothing is uploaded: the app serves the pages and runs every query itself, the same way a Python dashboard (Streamlit, Dash) is reachable only while its script is running. The link works while Super Ontology is open and sharing, and stops when you click **Stop sharing**, open another project or close the app.

## What viewers get

- The stories you tick, played in the page with the same controls as in the app (see [STORIES.md](STORIES.md)). Viewers may query only the fields their slides use, as for dashboards.
- The dashboards you tick, with every page, chart and slicer. Viewers can click marks to cross-filter, use slicers, switch pages and print. Their filtering happens in their own browser and changes nothing for you or anyone else.
- **Explore**, if you tick it: the records view (with its HR measures) and the patterns view.
- No editing. Viewers cannot add, move, rename or remove anything, and cannot import, save or export files.
- **Live updates.** Viewers check every few seconds. When you edit a shared dashboard, or a table reloads because its file changed or a timed refresh ran, their page catches up by itself.
- If your computer can no longer be reached (the app was closed, the computer is asleep or offline), viewers see a notice, and the page reconnects when it can. After you stop sharing, an old link says it has ended.

## Who can open it

| Choice                                      | Who                                         | How                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ------------------------------------------- | ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **This computer only**                      | You                                         | To check what viewers will see. The server listens on `127.0.0.1` only.                                                                                                                                                                                                                                                                                                                                             |
| **People on my network**                    | Devices on the same Wi-Fi or office network | The server listens on your network addresses, on a free port the system picks, and the dialog lists one link per address, named by its network (for example **Wi-Fi** `http://192.168.1.20:52814/…`, or **Tailscale** for a VPN both devices are in). On a Mac, macOS asks whether Super Ontology may accept incoming connections: allow it. On Windows, see below.                                                 |
| **Anyone with the link, over the internet** | Anyone you send the link to                 | Through a free [Cloudflare quick tunnel](https://developers.cloudflare.com/tunnel/get-started/quick-tunnels/). Super Ontology starts Cloudflare's `cloudflared` program, which connects out to Cloudflare and gives a random `https://….trycloudflare.com` address that forwards to the app. You need no Cloudflare account and no router or firewall changes. The server itself still listens on `127.0.0.1` only. |

### Windows Firewall and the network link

If Windows Firewall does not let Super Ontology accept connections, another device that opens a network link just keeps loading and never shows anything. Windows asks the first time a program listens, but often only for private networks, and not at all when its notifications are off. A new Wi-Fi is marked **Public** by default, where nothing is let in.

So when you share on your network, Super Ontology asks Windows which kinds of network the computer is on (Public, Private, Domain) and whether a firewall rule lets the app in on each. If one does not, the Share dialog says so, and **Allow on … networks** adds an inbound rule named "Super Ontology sharing" for this program only, on just those kinds of network, and turns off any rule that blocks it. Windows asks for administrator permission first. The rule lets in connections to Super Ontology only, and every link still needs its secret.

If the Wi-Fi is your home or office network, you can mark it **Private** instead, in Windows Settings → Network & internet → Wi-Fi → the network's properties. To remove the rule later, open "Windows Defender Firewall with Advanced Security" → Inbound Rules → "Super Ontology sharing".

The internet link needs `cloudflared` to be installed:

- **Windows:** `winget install --id Cloudflare.cloudflared`
- **macOS:** `brew install cloudflared`
- **Linux:** download it from [cloudflared's releases](https://github.com/cloudflare/cloudflared/releases).

Super Ontology looks for it on the `PATH` and where these installers put it, so an app that was already open when you installed it still finds it. To use a copy somewhere else, start the app with the `CLOUDFLARED_PATH` environment variable set to its full path.

Cloudflare states that quick tunnels are meant for testing and development: they have no uptime guarantee and handle at most 200 requests at a time. That is plenty for showing a dashboard to a few people. For a permanent address, set up a named Cloudflare Tunnel, Tailscale Funnel or a similar service yourself and point it at the "This computer only" link's port.

## Security

- **Every link has a new random secret** (24 characters, 144 bits) in its address. A request without it gets a plain "Not found", so someone who only knows your address and port learns nothing. Anyone who has the whole link can open it, so send it only to the people it is for. Stop and share again to make a new link; the old one stops working.
- **Dashboards only, or everything.** Without Explore, a viewer's browser may only query the fields the shared dashboards use: their worksheets' fields and filters, and the slicers' fields. A query for any other column is refused, even one crafted by hand. Viewers still see the names of the project's tables and columns. With Explore, viewers can see every record of every table.
- **Sensitive fields stay hidden** unless you tick **Show sensitive fields** when you share. Fields marked sensitive in Trust (see [TRUST.md](TRUST.md#sensitive-fields)) are removed from the copy of the project viewers get, along with every calculation that reads them, and any viewer query that reads one, directly or through a calculation, is refused. This applies with and without Explore.
- **What stays on your computer:** file paths, database server addresses and user names, source queries, quality checks, and worksheets and dashboards you did not share. Passwords are never sent.
- **Queries run against your model, not theirs.** The browser sends the description of a view, as the app window does, and the app compiles it against your own tables, relationships and calculations. The only thing taken from a viewer is the calculation of an Explore what-if scenario, which goes through the formula parser like any formula. Values are always bound parameters. At most 8 viewer queries run at a time, and each is cancelled after two minutes or when the viewer leaves.
- **The pages** are the app's own interface files, under the same Content Security Policy as the app window, and they cannot be framed by other sites. The secret does not leak to other sites as a referrer.
- **Plain HTTP on your network.** On a home or office network the link is `http://`, so others on that network could in principle read the traffic. The internet link is HTTPS between viewers and Cloudflare.
- Sharing never starts by itself and is not saved in the project. Opening another project or quitting the app ends it, and `cloudflared` is stopped with it.

## Running from source

The share server sends the built interface in `out/renderer`. Start the app with `npm start` (which builds first), or run `npm run build` once before `npm run dev`. `Start Super Ontology.bat` uses `npm start`.

## How it works

- `src/main/share/server.ts`: a Node `http` server in the main process. `GET /<secret>/…` serves `out/renderer`; `GET /<secret>/api/shared` returns the shared copy of the project; `GET /<secret>/api/version` returns the project and data versions viewers poll every 4 seconds (quick tunnels do not carry server-sent events, so polling works everywhere); `POST /<secret>/api/query` runs a view query on the app's engine.
- `src/shared/share/share.ts`: what a link shares (`sharedProject`), which fields a dashboards-only link may read (`dashboardFields`), and the model a viewer's query runs against (`viewerModel`).
- `src/main/share/tunnel.ts`: finds `cloudflared`, runs `cloudflared tunnel --no-autoupdate --url http://127.0.0.1:<port>`, and reads the address from its output.
- In the browser there is no preload bridge, so `src/renderer/src/main.tsx` installs `share/webApi.ts` as `window.ontology` (queries go to the server; everything else is refused) and renders `share/SharedApp.tsx`, which shows the dashboards and Explore with `store.readOnly` set.
- In the app window, `shareSync.ts` sends the project to the server 0.7 seconds after each edit and signals data changes.
