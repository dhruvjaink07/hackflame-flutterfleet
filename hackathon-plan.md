# Scar: Hack the Flame 2.0 Team Plan

**Track:** Produck, "Search for Agents"
**Team:** 3 log
**Hamara target:** kal (27 Dec) subah **9 AM tak submit**, 10 AM tak sab khatam

> "Scar" abhi working name hai. Badalna ho toh badal sakte hain.

## 1. Hum kya bana rahe hain

AI agents ke liye ek search engine. Aaj agent ko ek line ka answer chahiye hota hai, par usse poora page mil jaata hai. Hamara engine sirf **sahi page ka sahi hissa** dega, proof ke saath.

**Pitch line:** "Other search engines tell agents what looks right. Ours remembers what actually worked."

## 2. Engine ke 3 endpoints

Local HTTP server (`127.0.0.1`), teeno JSON POST. Har request mein `contract: "agent-search/1"` aata hai.

| Endpoint | Input | Output |
|---|---|---|
| `/find` | `query`, `role`, `freshness`, optional `source.search_url` | `results` (max 10): `url`, `title`, `date`, `trust` (0 se 1), `why` (max 300 characters) |
| `/inspect` | `url`, `query` | `outline` (`slice_id`, `kind`, `title`, `tokens`) aur `warnings` |
| `/open` | `url`, `slice_id` | `slice_id`, `kind`, `content`, `date`, `warnings` |

- **Error format:** `{"error": {"code": "not_found", "message": "No such slice."}}`
- **Time limit:** 20 seconds per call (kuch bade sources ke liye 60)
- **Reply size:** `/find` aur `/inspect` 64 KiB, `/open` 256 KiB
- Redirect mat bhejna, woh failure count hota hai

## 3. 10 blockers aur unka solution

| # | Blocker | Hum kya banayenge | Owner | Priority |
|---|---|---|---|---|
| 1 | Poora page wapas aata hai | Page ko slices mein todna, sirf best slice dena | A | Must |
| 2 | Link claim ko support nahi karta | Exact sentence dena; supported, contradicted ya missing batana | C | Must |
| 3 | Page mein chhupe instructions | Hidden text alag karke flag karna | A | Must |
| 4 | Login wale page khaali dikhte hain | Login page pehchaan kar `login_required` batana | C | Must |
| 5 | Purane page upar aate hain | Date aur version nikalna, purane pages mark karna | B | Must |
| 6 | Spam answer jaisa lagta hai | Asli test wale sources upar, copied aur affiliate pages neeche | B | Must |
| 7 | Tables kharab ho jaati hain | Har value ke saath row aur column ka naam rakhna | A | Basic |
| 8 | Har lookup slow hai | Pehle simple fetch, zaroorat par hi browser; cache | A | Basic |
| 9 | Sabko same results milte hain | Role ke hisaab se ranking | B | Must |
| 10 | Search failure se nahi seekhta | Command ka result save karke ranking badalna | C | Demo |

**Blocker 3 ka dhyan rakhna:** hidden text ko poora delete mat karna. Ek practice task usi hidden sentence ko quote karne ko kehta hai. Usse "untrusted" mark karke evidence ki tarah rakho.

### Blocker 10 simple mein

1. Agent A ek fix try karta hai aur woh fail ho jaata hai.
2. Engine save karta hai: error, source, version, command, exit code.
3. Agent B wahi cheez search karta hai.
4. Failed fix neeche dikhta hai, reason ke saath. Agent B sahi fix pehli baar mein kar leta hai.

Rules:
- Version match hona chahiye.
- Failed result neeche jaaye, delete na ho.
- Page badal jaaye toh purane failures count na hon.
- Yeh alag endpoint par rahega aur benchmark run ke time band rahega.

## 4. Kaun kya karega

| Person | Naam | Role | Kaam |
|---|---|---|---|
| **A** | _______ | Page Reader | Fetch, slices, tables, hidden text, cache, `/inspect`, `/open` |
| **B** | _______ | Search aur Ranking | `/find`, dates, versions, spam, roles |
| **C** | _______ | Proof aur Delivery | Server setup, exact quotes, login detection, blocker 10, benchmark, video |

**Kaise chunein:** HTML parsing mein strong hai toh A, logic aur algorithms mein strong hai toh B, full-stack aur presentation mein theek hai toh C.

## 5. Kickoff se pehle

**Project code abhi nahi likhna.** Pehle se bana project allowed nahi hai.

**Sab log:**
- [ ] Produck account banao (GitHub se sign in)
- [ ] Hack the Flame 2.0 page par register karo (Unstop par nahi)
- [ ] Same team join karo
- [ ] Node.js 22+ install karo
- [ ] Produck plugin install karke team se pair karo

**Alag-alag:**
- [ ] **A:** benchmark guide ka login section padhe
- [ ] **B:** 8 practice prompts padhe aur zarooratein note kare
- [ ] **C:** team pass le, aur section 10 ke sawaal organisers se poochhe

## 6. Timeline

> Kickoff **aaj 5 PM** maana hai. Yeh confirm karna baaki hai.

| Time | A | B | C |
|---|---|---|---|
| 5:00-5:30 PM | Saath mein: repo, data format, file ownership | Same | Same |
| 5:30-8:00 PM | Fetch, slices, `/inspect`, `/open` | `/find`, keyword ranking | Server, smoke check, test cases |
| 8:00-8:30 PM | **Merge 1 + practice run** | Same | Same |
| 8:30-11:30 PM | Tables, hidden text | Dates, versions, roles | Exact quotes, login detection |
| 11:30 PM-12:00 AM | **Merge 2 + practice run** | Same | Same |
| 12:00-2:00 AM | Cache, speed | Spam ranking | Blocker 10 |
| 2:00-2:30 AM | **Merge 3 + practice run** | Same | Same |
| 2:30-6:00 AM | Sleep | Sleep | Sleep |
| 6:00-7:30 AM | Reader bugs + practice runs | Ranking bugs | Reuse lift + demo setup |
| 7:30-8:00 AM | **Code freeze + final benchmark run** | Same | Same |
| 8:00-9:00 AM | README | Write-up | 3-minute video |
| **9:00 AM** | **SUBMIT** | Same | Same |
| 9:00-10:00 AM | Sirf buffer | Same | Same |

### Sabse pehla test

Ek lamba API page lo aur poochho: "Ek minute mein kitne uploads allowed hain?"

- [ ] `/inspect` sections dikhata hai
- [ ] `/open` sahi section deta hai
- [ ] Answer exact hai
- [ ] Poore page se kam se kam **70% kam tokens** lage

## 7. Produck kya hai aur kaise use karein

Produck Google Maps jaisa hai. Claude Code ya Codex driver hai jo code likhta hai, aur Produck pehle se test kiye hue steps batata hai. **Produck khud code nahi likhta.** Judges uska record dekhte hain, isliye use karna zaroori hai.

| Kab | Command |
|---|---|
| Kickoff par | `/draw-theme` |
| Naya kaam shuru karne se pehle | `/find-workflow` |
| Kaam poora hone par aur har merge ke baad | `produck check` |

Workflow mil jaaye toh follow karo, na mile toh normal tareeke se banao.

**Reuse lift (C, subah 6:00-7:30):** ek chhota kaam pehle bina workflow ke karo, phir saved workflow se. Dono ka pass rate, turns aur time likh lo.

## 8. Benchmark

1. **Check:** `bash run-benchmark.sh`
2. **Practice:** `MODE=practice`, team ke paas total **20 runs**
3. **Final:** `MODE=final`, sirf **1 run**, aaj 6 PM IST se open

- Ek baar mein ek hi cheez badlo aur har score note karo.
- Practice run C chalayega. Subah 6:00-7:30 ke beech A chalayega.

## 9. Submission

- [ ] Public GitHub repo
- [ ] Demo video (max 3 minute)
- [ ] Write-up: engine kya karta hai aur Produck kaise use kiya
- [ ] Deployed URL (optional)

**Video mein 3 cheezein:**
1. Poora page vs hamara slice, token count ke saath
2. Hidden instruction pakda jaana
3. Agent A fail hota hai, Agent B usse seekh kar pehli baar mein sahi karta hai

**Prize:** pehla Rs 20,000, doosra Rs 10,000

## 10. Organisers se confirm karna hai

- [ ] Kickoff ka exact time kya hai?
- [ ] Submission ki exact deadline kya hai? (Brief ka timer 27 Dec, 5 PM IST dikhata hai)
- [ ] Submission kahan karna hai?
- [ ] Produck mein workflow save aur replay kaise karte hain?
- [ ] Kya engine ke andar LLM call allowed hai?

## 11. Team rules

1. **5:30 PM ke baad data format mat badlo.**
2. Apni files mein kaam karo, merge sirf tay time par.
3. 30 minute se zyada atke ho toh team ko batao.
4. **Team pass, tokens aur run keys GitHub par kabhi mat daalo.** Repo public hoga.

**Time kam pade toh is order mein kaato:**
1. Page-change alerts (8)
2. PDF aur charts (7), HTML tables rakho
3. Blocker 10 ko chhota karo: ek error, do agents

**Blockers 1, 2 aur 3 mat kaatna.**

## 12. Links

- Hackathon page: https://hack.produck.dev/flame
- Benchmark guide: https://hack.produck.dev/flame/benchmark/
- Team dashboard: https://agentic.tryproduck.com/hackathon/flame
- Registration: https://thenymble.com/events/hack-the-flame-2-0
- Leaderboard: https://bench.hack.produck.dev/board/flame
- Problem brief: https://claude.ai/artifact/6JDoXSzzeT7rAVF1Z91x9h
- Discord: https://discord.gg/67v9uHJhv
- WhatsApp: https://chat.whatsapp.com/FLuvHbGPeRV6u5nwbziart
