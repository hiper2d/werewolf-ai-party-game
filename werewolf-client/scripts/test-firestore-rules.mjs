// Checks firestore.rules against the local Firestore emulator: what a browser may read and
// write (its own live view, its own presence entry) and what it may not.
// Run from the repo root:
//   java -jar ~/.cache/firebase/emulators/cloud-firestore-emulator-*.jar --host 127.0.0.1 --port 8080 --rules firestore.rules &
//   node werewolf-client/scripts/test-firestore-rules.mjs
// Nothing here touches the real database.
const BASE = 'http://127.0.0.1:8080/v1/projects/demo-rules/databases/(default)/documents';
const b64 = o => Buffer.from(JSON.stringify(o)).toString('base64url');
const token = uid => `${b64({alg: 'none', typ: 'JWT'})}.${b64({sub: uid, user_id: uid, iat: 0, exp: 4102444800, aud: 'demo-rules', iss: 'https://securetoken.google.com/demo-rules'})}.`;
const as = uid => uid === 'admin' ? {Authorization: 'Bearer owner'} : uid ? {Authorization: `Bearer ${token(uid)}`} : {};
const str = v => ({stringValue: v});
const map = fields => ({mapValue: {fields}});
const call = async (uid, method, path, body) => {
    const r = await fetch(BASE + path, {method, headers: {'Content-Type': 'application/json', ...as(uid)}, body: body && JSON.stringify(body)});
    return r.status;
};
// commit with a server-timestamp transform on s.<uid>.at, as the web SDK's updateDoc does
const say = (uid, entryUid, state, {extra = {}, mask, noTransform, docId = 'g1'} = {}) => fetch(
    'http://127.0.0.1:8080/v1/projects/demo-rules/databases/(default)/documents:commit',
    {method: 'POST', headers: {'Content-Type': 'application/json', ...as(uid)}, body: JSON.stringify({writes: [{
        update: {name: `projects/demo-rules/databases/(default)/documents/gamePresence/${docId}`,
            fields: {s: map({[entryUid]: map({state: str(state), ...(noTransform ? {at: {integerValue: '5'}} : {}), ...extra})})}},
        updateMask: {fieldPaths: mask ?? [`s.${entryUid}`]},
        currentDocument: {exists: true},
        ...(noTransform ? {} : {updateTransforms: [{fieldPath: `s.${entryUid}.at`, setToServerValue: 'REQUEST_TIME'}]}),
    }]})}).then(r => r.status);

let failed = 0;
const expect = (name, got, want) => { const ok = got === want; if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${got}${ok ? '' : ` (wanted ${want})`}`); };

await call('admin', 'DELETE', '/gamePresence/g1');
expect('admin creates the doc', await call('admin', 'PATCH', '/gamePresence/g1', {fields: {gameId: str('g1'), members: map({u_host: str('Host'), u_friend: str('Alice')})}}), 200);

expect('member reads', await call('u_friend', 'GET', '/gamePresence/g1'), 200);
expect('stranger cannot read', await call('u_other', 'GET', '/gamePresence/g1'), 403);
expect('signed-out cannot read', await call(null, 'GET', '/gamePresence/g1'), 403);
expect('member cannot read a missing doc', await call('u_friend', 'GET', '/gamePresence/nope'), 403);
expect('nobody lists the collection', await call('u_friend', 'GET', '/gamePresence'), 403);

expect('member writes own first entry', await say('u_friend', 'u_friend', 'here'), 200);
expect('member writes own entry again', await say('u_friend', 'u_friend', 'away'), 200);
expect('second member writes own entry', await say('u_host', 'u_host', 'here'), 200);
expect('member cannot write another entry', await say('u_friend', 'u_host', 'away'), 403);
expect('stranger cannot write', await say('u_other', 'u_other', 'here'), 403);
expect('a state outside here/away is refused', await say('u_friend', 'u_friend', 'dead'), 403);
expect('an extra field in the entry is refused', await say('u_friend', 'u_friend', 'here', {extra: {note: str('x')}}), 403);
expect('a client-chosen time is refused', await say('u_friend', 'u_friend', 'here', {noTransform: true}), 403);
expect('member cannot change members', await call('u_friend', 'PATCH', '/gamePresence/g1?updateMask.fieldPaths=members', {fields: {members: map({u_friend: str('Alice'), u_other: str('X')})}}), 403);
expect('member cannot add a top-level field', await call('u_friend', 'PATCH', '/gamePresence/g1?updateMask.fieldPaths=x', {fields: {x: str('y')}}), 403);
expect('member cannot delete', await call('u_friend', 'DELETE', '/gamePresence/g1'), 403);
expect('member cannot create', await call('u_friend', 'PATCH', '/gamePresence/g2', {fields: {members: map({u_friend: str('A')})}}), 403);
// the old rules still hold
expect('own view listener allowed (no doc yet)', await call('u_friend', 'GET', '/gameViews/g1__u_friend'), 404);
expect("another's view refused", await call('u_friend', 'GET', '/gameViews/g1__u_host'), 403);
expect('game doc refused', await call('u_friend', 'GET', '/games/g1'), 403);
// a removed player loses access when the server rewrites members
await call('admin', 'PATCH', '/gamePresence/g1?updateMask.fieldPaths=members', {fields: {members: map({u_host: str('Host'), u_new: str('Bob')})}});
expect('removed player cannot read', await call('u_friend', 'GET', '/gamePresence/g1'), 403);
expect('removed player cannot write', await say('u_friend', 'u_friend', 'here'), 403);
console.log(failed ? `${failed} FAILED` : 'all passed');
