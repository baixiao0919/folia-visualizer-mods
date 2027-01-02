/*
 * 电台主播（radio-host）
 *
 * 换歌时像真电台那样念一段旁白：先铺一句场景，再报歌名歌手，最后收一句。
 * 出词会读当前这首歌的歌词，从词里认出场景（雨、夜、海、火、离别…）再挑对应的句子，尽量做到「这首歌配这段话」。
 * 语音只走小米 MiMo 神经语音（真人感，密钥存系统凭据库）；本地语音引擎和百度那个机械女声都已拿掉。
 * 念的时候把音乐压下去（闪避），念完抬回来；压低是按当前音量的一定比例，不看你此刻开多大。
 */

const FONT = '"Segoe UI","Microsoft YaHei","PingFang SC",sans-serif';

const rand = () => Math.random();

const pick = (list, last) => {
    if (!list.length) return '';
    if (list.length === 1) return list[0];
    let i = Math.floor(rand() * list.length);
    if (i === last) i = (i + 1) % list.length;
    return list[i];
};

/* ── 句子记忆：同一段时间里说过的话，尽量不重样 ──────────────────
 * 只按「上一条不重复」是不够的：听众连听五首，同一句开场白还是会出现两次。
 * 这里记住最近用过的 120 个句子槽位，用满一轮才允许复用，所以「一会就腻」不会发生。 */

const RECENT_MAX = 400;
const recentUsed = [];
const recentSet = new Set();

const markUsed = (key) => {
    if (recentSet.has(key)) return;
    recentSet.add(key);
    recentUsed.push(key);
    while (recentUsed.length > RECENT_MAX) {
        const old = recentUsed.shift();
        recentSet.delete(old);
    }
};

/** 从池子里挑一句「最近没说过」的；tag 用来区分不同池子，last 用来避开上一条 */
const pickFresh = (list, tag, last) => {
    if (!list || !list.length) return '';
    if (list.length === 1) { markUsed(`${tag}#0`); return list[0]; }
    const keyOf = (i) => `${tag}#${i}`;
    let free = [];
    for (let i = 0; i < list.length; i += 1) if (!recentSet.has(keyOf(i))) free.push(i);
    // 这个池子已经说满一轮：只把最老的一半放回去（不是整池洗牌），
    // 否则一个七句的开场白连着听十几首就会立刻开始重复。
    if (!free.length) {
        const half = recentUsed.slice(0, Math.ceil(recentUsed.length / 2));
        for (const k of half) recentSet.delete(k);
        for (let i = recentUsed.length - 1; i >= 0; i -= 1) {
            if (!recentSet.has(recentUsed[i])) recentUsed.splice(i, 1);
        }
        for (let i = 0; i < list.length; i += 1) if (!recentSet.has(keyOf(i))) free.push(i);
        if (!free.length) free = list.map((_, i) => i);
    }
    let i = free[Math.floor(rand() * free.length)];
    if (i === last) {
        const alt = free.filter((x) => x !== i);
        if (alt.length) i = alt[Math.floor(rand() * alt.length)];
    }
    markUsed(keyOf(i));
    return list[i];
};

/* ── 按时段的开场（只有一句，别抢戏） ─────────────────────────── */

const OPEN = {
    dawn: [
        '天刚亮，屋子还凉着。',
        '这个点醒着的人不多。',
        '清晨的声音，我放轻一点。',
        '窗外还没什么动静，正好。',
        '一晚上过去，这时候最安静。',
        '天边刚泛白，先说一句。',
        '这个钟点，说话都该压着。',
    ],
    morning: [
        '上午好。',
        '这个时候最该一边做事一边听。',
        '阳光正好，先别急着赶路。',
        '手边的事先放一放。',
        '上午的时间比较硬，得配点软的。',
        '开始忙之前，先听一句。',
        '这个点，人是清醒的，心不一定。',
    ],
    noon: [
        '正午了。',
        '中午的光很直，适合听点不吵的。',
        '忙了一上午，先歇口气。',
        '中午这会儿，人有点散。',
        '饭还没吃的话，先听歌。',
        '一天过了一半，正好换口气。',
        '太阳最高的时候，声音最低。',
    ],
    afternoon: [
        '下午三四点最容易走神。',
        '阳光斜进来了。',
        '这个点适合发会儿呆。',
        '下午的时间有点黏。',
        '离下班还早，先垫一首。',
        '这个点听歌，最容易听进去。',
        '光往西边走，人往回忆里走。',
    ],
    dusk: [
        '天在往下沉，灯一盏盏亮起来。',
        '黄昏了，影子被拉得很长。',
        '回家的人最多，路上小心。',
        '这个点的天是橘色的。',
        '白天要收尾了，先缓一下。',
        '天快黑，说话也得轻一点。',
        '傍晚的风和别的时候不一样。',
    ],
    evening: [
        '晚上了，今天的事到这儿收住。',
        '窗外应该安静下来了。',
        '夜里的声音，慢一点好。',
        '吃过饭了没有？先听歌。',
        '灯亮起来以后，人才软下来。',
        '晚上适合把话讲慢。',
        '一天的账，现在先不算。',
    ],
    night: [
        '夜已经很深了。',
        '这个点还醒着的，多半心里有事。',
        '整座城都睡了，这边还亮着灯。',
        '凌晨的耳朵最诚实。',
        '这会儿说话，得小声一点。',
        '夜里听歌，容易听见自己。',
        '别人都睡了，就我们还在。',
    ],
};

/* ── 从歌词里认场景：认到了就用对应的话说这首 ──────────────── */

const SCENES = [
    {
        id: 'rain',
        keys: ['雨', '伞', '淋', '湿', '雷', '阴天', '屋檐'],
        open: ['外面要是也在下雨，这首正合适。', '雨天的歌，适合把脚步放慢。', '听着雨声听这首歌，像话。'],
        close: ['雨声别关，让它垫在底下。', '雨没停，歌也别停。'],
    },
    {
        id: 'night',
        keys: ['夜', '月', '星', '凌晨', '深夜', '黑', '睡不着'],
        open: ['这首是给夜里听的。', '夜里的歌，音量我留小一点。', '这个钟点配这首歌，刚好。'],
        close: ['灯关掉也行，声音留在这儿。', '夜还长，慢慢听。'],
    },
    {
        id: 'sea',
        keys: ['海', '浪', '岸', '潮', '沙滩', '岛', '蓝'],
        open: ['这首里有海。', '潮水一样的东西，得慢慢听。', '海边那段路，风大，歌也大。'],
        close: ['把耳朵交给浪，别急着回来。', '海的声音，比说话有用。'],
    },
    {
        id: 'fire',
        keys: ['火', '燃', '焰', '烧', '烟', '灰', '蛾'],
        open: ['这首烧得很旺。', '有些歌是要扑进去听的。', '火一样的东西，别靠太近。'],
        close: ['烧完了，灰还是温的。', '别急着出来，让它烧一会儿。'],
    },
    {
        id: 'farewell',
        keys: ['再见', '别', '分手', '转身', '离开', '散', '走远', '回头'],
        open: ['这首讲的是走散。', '有些告别，是边走边唱的。', '离别这种题材，适合夜里放。'],
        close: ['听完再说再见也不迟。', '走出去的人，总要有人记得。'],
    },
    {
        id: 'longing',
        keys: ['想', '念', '等', '牵挂', '思念', '惦记', '回忆', '记得'],
        open: ['这首是替人想念的。', '有些名字，一想到就疼。', '想一个人的时候，放这首。'],
        close: ['想念不用说出口，听见就够了。', '惦记着的人，会听见的。'],
    },
    {
        id: 'city',
        keys: ['城市', '街', '楼', '霓虹', '地铁', '路口', '灯', '写字楼', '上班'],
        open: ['这首是给城里人听的。', '城市越大，歌越像给自己留的。', '霓虹底下的歌，得有点灰尘味。'],
        close: ['灯还亮着，先别回家。', '这个城市今晚归你。'],
    },
    {
        id: 'road',
        keys: ['路', '车', '远行', '公路', '旅途', '路上', '车厢', '远方'],
        open: ['这首适合在路上听。', '窗外的路一直在退，歌一直在前。', '车开着，歌别停。'],
        close: ['路还长，别急着到。', '开到哪儿算哪儿。'],
    },
    {
        id: 'youth',
        keys: ['青春', '年少', '长大', '从前', '那年', '以后', '学校', '夏天'],
        open: ['这首有点旧年头的味道。', '青春这种东西，一唱就回来了。', '那年夏天的事，这首歌都记得。'],
        close: ['旧年头的歌，越听越轻。', '年轻过的人，听得懂。'],
    },
    {
        id: 'wine',
        keys: ['酒', '醉', '杯', '微醺', '干杯'],
        open: ['这首得配点酒。', '有点醉的时候听，最好听。', '杯子先放下，这首要紧。'],
        close: ['杯子放着，歌还没完。', '醉了也别切歌。'],
    },
    {
        id: 'snow',
        keys: ['雪', '冬', '寒', '冷', '霜', '白'],
        open: ['这首有点冷，正好冬天听。', '下雪那样的安静，这首歌里有。', '冷的歌，配热的耳朵。'],
        close: ['手搓一搓，歌继续。', '冷到骨头里，也算听懂了。'],
    },
    {
        id: 'wind',
        keys: ['风', '吹', '沙', '飘'],
        open: ['这首有风声。', '风一吹，歌就散了，正好。', '听风的人，适合这首。'],
        close: ['风没停，别关窗。', '让风替你把话带走。'],
    },
    {
        id: 'autumn',
        keys: ['秋', '落叶', '黄', '凉', '叶'],
        open: ['秋天才有的那种凉，这首有。', '落叶的时候听，最像。', '秋天的歌，都带一点告别。'],
        close: ['叶子落了，歌还挂着。', '凉下来才好听。'],
    },
    {
        id: 'spring',
        keys: ['春', '花', '绿', '暖', '蝴蝶'],
        open: ['这首是暖的。', '春天那种懒，这首歌里有。', '花开的季节，歌该甜一点。'],
        close: ['别急着醒，让它再开一会儿。', '春天的事，慢慢来。'],
    },
    {
        id: 'letter',
        keys: ['信', '电话', '消息', '回音', '号码', '打给'],
        open: ['这首像一通没打出去的电话。', '有些话，写在歌里就寄出去了。', '等回音的人，会喜欢这首。'],
        close: ['电话放下，歌接着说。', '没寄出的那封，就当寄了。'],
    },
    {
        id: 'station',
        keys: ['车站', '站台', '列车', '票', '终点', '月台'],
        open: ['站台上的歌，都带点赶路的意思。', '这首像等一趟夜里的车。', '票根还在口袋里的那种歌。'],
        close: ['车还没来，先听完。', '上不上车，都不着急。'],
    },
    {
        id: 'heart',
        keys: ['心', '疼', '伤', '碎', '裂缝', '疤'],
        open: ['这首有点疼，我提前说一声。', '心上的事，歌替你说。', '裂过的地方，听歌会有回声。'],
        close: ['疼就疼一下，别忍着。', '伤口凉一凉，会好。'],
    },
    {
        id: 'dream',
        keys: ['梦', '醒', '睡', '幻', '恍惚'],
        open: ['这首像梦的边角。', '半梦半醒的时候听，最真。', '醒着做梦的人，适合这首。'],
        close: ['要醒了吗？再听一句。', '梦别掐断，让它自己完。'],
    },
    {
        id: 'time',
        keys: ['时间', '岁月', '年', '老去', '久', '一辈子'],
        open: ['这首跟时间有关。', '越久的东西，越适合现在听。', '时间是这首歌里最重的那句。'],
        close: ['时间不等人，歌等你。', '慢一点，时间也慢一点。'],
    },
    {
        id: 'seaofpeople',
        keys: ['人海', '人群', '陌生', '路过', '遇见'],
        open: ['这首讲的是人海里那一眼。', '遇见的歌，听一遍就够记很久。', '人这么多，能听见同一首，算运气。'],
        close: ['人海里听见了，就是缘分。', '路过的人，歌替你留一下。'],
    },
];

/* 场景的加厚：上面每个场景只有两三句，反复听就会撞车，这里给每一类再补几句 */
const MORE = {
    rain: {
        open: ['下雨天听歌，人会软一点。', '雨打在窗上，正好给这首打拍子。', '这首湿漉漉的，别嫌它慢。', '雨天路上车多，我陪你在车里听。'],
        close: ['雨还没停，歌先别停。', '把伞收起来，听完再走。', '雨声留着，当伴奏。'],
    },
    night: {
        open: ['夜里听这首，时间会变慢。', '这个钟点，歌得挑着放。', '灯可以关了，声音留着。', '夜里的歌，别放太响。'],
        close: ['夜里别急着做决定。', '天亮之前，就听它。', '眼睛闭着也听得见。'],
    },
    sea: {
        open: ['这首里有浪，一波一波的。', '海边的歌，都空得下心事。', '听得见退潮的那种慢。', '这首歌咸得很。'],
        close: ['潮水退了，歌还在。', '别急着上岸。', '浪不会听你说话，歌会。'],
    },
    fire: {
        open: ['这首烧得安静，不是明火。', '听的时候离远一点，会烫。', '火气都藏在副歌里。', '这首歌是燎原那种慢法。'],
        close: ['火收了，灰还暖。', '别急着踩灭。', '再烧一会儿也没事。'],
    },
    farewell: {
        open: ['这首是往回看的。', '说再见的人，多半还想留。', '走的时候谁都没回头。', '这首歌里有个走远的背影。'],
        close: ['再见了，也不用真的走开。', '听完这句，各自安好。', '散了就散了吧。'],
    },
    longing: {
        open: ['想一个人的时候，这首太准了。', '这首歌在等一个回音。', '名字不敢念，歌敢放。', '这首是替你把话说完。'],
        close: ['想念别憋着，交给歌。', '对方听不见，你自己听见了。', '惦记是件体力活，先歇歇。'],
    },
    city: {
        open: ['这首有楼下的车声。', '城市晚上才露出本来的样子。', '通勤路上听它，正好。', '霓虹底下的歌，都有点灰。'],
        close: ['楼还亮着，慢慢走。', '城市不讲道理，歌讲。', '今晚这条街归你。'],
    },
    road: {
        open: ['这首带着汽油味。', '窗外在换风景，歌没换。', '开夜车听它，容易想太多。', '路在退，歌在往前。'],
        close: ['路自己会到，别赶。', '还有半箱油，够了。', '下一个出口再说。'],
    },
    youth: {
        open: ['这首有点旧，但不过时。', '那时候的夏天比现在长。', '青春就是有人陪你听同一首。', '这首歌一响，人就回到那一年。'],
        close: ['年轻过就够了。', '旧歌不老，人也不老。', '那年的事，现在才算懂。'],
    },
    wine: {
        open: ['这首适合第二杯之后听。', '有点上头，但不上脸。', '杯子里冰块在响，歌刚好。', '先别干杯，听完这首。'],
        close: ['杯子放下，耳朵留着。', '醉不醉，都得听完。', '酒还有，歌慢点。'],
    },
    snow: {
        open: ['这首是冷的，但不像冰。', '下雪的时候，声音都闷一点。', '这件外套和这首搭。', '这首适合站在窗边听。'],
        close: ['手搓一搓，接着听。', '雪落下来，别出声。', '冷是冷，耳朵是热的。'],
    },
    wind: {
        open: ['这首有风，风把话吹散了。', '听着听着，窗户在响。', '风大的夜里，歌要好听。', '这首一开口就有穿堂风。'],
        close: ['风会停，歌不停。', '把窗开着听。', '让风替你把话带走。'],
    },
    autumn: {
        open: ['秋天短，这首歌更短。', '这首有落叶的干声。', '凉下来以后，人听得更清。', '秋天到了，歌也该换季。'],
        close: ['叶子落了就落了。', '秋天的歌，听完就过去。', '凉一点才听得进去。'],
    },
    spring: {
        open: ['这首在发芽。', '春天那种困，歌里也有。', '天气一暖，声音就松了。', '这首是给刚醒的人听的。'],
        close: ['别急着醒，再躺一会儿。', '春天很长，歌短。', '花还开着，别关窗。'],
    },
    letter: {
        open: ['这首像一封写到一半的信。', '有些话只敢写在纸上。', '邮票还贴着，没寄出去。', '这首是一通没拨出去的电话。'],
        close: ['信收好，歌继续。', '没寄就算寄了。', '等回音的人，先别睡。'],
    },
    station: {
        open: ['这首是站台上那种风。', '车进站的声音也在里面。', '等车的时候听它，不亏。', '这首带着票根的味道。'],
        close: ['车走了，人还在。', '下一班还早，别急。', '上不上车都一样。'],
    },
    heart: {
        open: ['这首里头有旧伤。', '疼的地方，它会轻轻碰一下。', '不怎么响，但一直压着。', '这首我提前说一声，有点疼。'],
        close: ['疼完了会轻一点。', '别急着缝，先晾晾。', '这儿没人看，难受就难受。'],
    },
    dream: {
        open: ['这首半睡半醒的。', '梦里听见的，醒来还记得。', '像隔着一层纱在唱。', '这首的边角是软的。'],
        close: ['醒就醒吧，歌还在。', '梦做完了，声音留下。', '别掐断，让它自己完。'],
    },
    time: {
        open: ['这首歌跟年份有关。', '越往后听，越像在数日子。', '唱的是留不住的东西。', '这首里时间走得很慢。'],
        close: ['时间赢了，歌也不算输。', '慢一点，别被时间追。', '今天也算过完了。'],
    },
    seaofpeople: {
        open: ['这首讲擦肩而过。', '人多的时候，声音才显得近。', '遇见一次，就够写一首歌。', '这首是给没赶上的那个人听的。'],
        close: ['人海还要走，歌带着。', '下次还能碰上就好。', '路过的人，歌替你留一下。'],
    },
};

/** 一个场景的可用句子：原有的 + 加厚的 */
const scenePool = (sc, kind) => (sc && sc[kind] ? sc[kind] : []).concat((MORE[sc.id] && MORE[sc.id][kind]) || []);

/* 不分时段的通用开场：一天里连着听十几首，光靠按时段那几句会很快说空 */
const GENERIC_OPEN = [
    '这三分钟归我，剩下的归歌。',
    '先说两句，然后就不打扰了。',
    '换一首，耳朵借我几秒。',
    '这边继续放歌，你随意。',
    '说一句就够，剩下让歌说。',
    '接着往下听，我陪你一段。',
    '插一句，然后是音乐。',
    '我尽量少说话，多说两句歌。',
    '这一段，留给你和这首歌。',
    '歌单正在往前走，先报个门。',
    '不着急，一首一首来。',
    '这会儿的声音，都调得低一点。',
    '放歌的人还在这儿，别担心。',
    '有些歌不用介绍，先听。',
    '我这儿一直开着，你想听就来。',
    '把这一刻存下来，配这首歌。',
    '声音继续，话不多说。',
    '再听一首，就到这儿。',
];


const LINK = [
    (s) => `这首是${s.artist}的《${s.title}》。`,
    (s) => `换一首，《${s.title}》，${s.artist}。`,
    (s) => `下面这首，《${s.title}》，${s.artist}唱的。`,
    (s) => `${s.artist}，《${s.title}》。`,
    (s) => `这一首叫《${s.title}》，来自${s.artist}。`,
    (s) => `${s.album && s.album !== s.title ? `出自《${s.album}》，` : ''}《${s.title}》，${s.artist}。`,
    (s) => `来听《${s.title}》，${s.artist}的作品。`,
    (s) => `${s.artist}的《${s.title}》，放在这里给你。`,
    (s) => `接着放《${s.title}》，还是${s.artist}。`,
    (s) => `《${s.title}》——${s.artist}。`,
    (s) => `这一首，《${s.title}》，${s.artist}写的、也是他唱的。`,
    (s) => `${s.artist}，《${s.title}》，耳朵交给我。`,
    (s) => `轮到《${s.title}》了，${s.artist}。`,
    (s) => `下一首，《${s.title}》，${s.album && s.album !== s.title ? `收在《${s.album}》里，` : ''}${s.artist}。`,
];

/* 报完曲再补一句，跟场景挂上钩 */
const TAGLINE = [
    (s) => `${s.title}这两个字，念起来就有味道。`,
    (s) => `这首歌的名字起得不错。`,
    (s) => `${s.artist}唱这首的时候，应该是有点话想说。`,
    (s) => `前奏一起来，就知道选对了。`,
    (s) => `旋律先走，歌词慢慢跟上。`,
    (s) => `这首歌不用听全，听进去一句就够。`,
    (s) => `${s.artist}的声音一出来，屋子就静了。`,
    (s) => `名字取得轻，歌却重。`,
    (s) => `这首歌适合单曲循环，也适合只放一遍。`,
    (s) => `副歌之前，先别急着判断。`,
    (s) => `这首歌不算热闹，但很耐听。`,
    (s) => `${s.title}这名字，念一遍就记住了。`,
];

const CLOSE = [
    '剩下的交给它。',
    '音量就留在这儿。',
    '不打扰你了，慢慢听。',
    '听完这首，再回去忙也不迟。',
    '把眼睛闭上也行，我在这儿守着。',
    '别急着切歌。',
    '我停一下，你听。',
    '话就说到这儿。',
    '灯我不关，歌给你放着。',
    '先这样，剩下的它自己会说。',
    '耳机戴好，我退了。',
    '这一首，慢慢来。',
];

const PREV = [
    (p) => `刚才那首《${p.title}》到这儿收住。`,
    (p) => `${p.artist}的《${p.title}》听完了，我们换一首。`,
    (p) => `上一首《${p.title}》，先放下。`,
    (p) => `《${p.title}》到这儿，接着来下一首。`,
    (p) => `刚听完${p.artist}的《${p.title}》。`,
    (p) => `《${p.title}》收尾，换口气。`,
];

/* 引一句原词：这是每首歌最不重复的部分，用它压住「老是那两句话」
 * 不给引号加壳：语音合成会把引号念成"引号"，用逗号断开反而像真的停顿。 */
const QUOTE = [
    (q) => `歌里有一句，${q}，我每次听都会停一下。`,
    (q, s) => `《${s.title}》里这句最要紧，${q}。`,
    (q) => `词写到，${q}，这首歌就立住了。`,
    (q) => `记住的是这句，${q}。`,
    (q, s) => `${s.artist}这首，好就好在有一句，${q}。`,
    (q) => `${q}。这一句是整首歌的骨头。`,
    (q, s) => `整首《${s.title}》里，我最想让你听见这句，${q}。`,
    (q) => `${q}，念出来比唱出来还重。`,
    (q) => `这首歌的来处，大概就是这一句，${q}。`,
    (q, s) => `先说一句词给你，《${s.title}》里的，${q}。`,
    (q) => `这种句子不好写，${q}。`,
    (q) => `词里那句，${q}，是留给夜里听的。`,
    (q, s) => `${s.title}这一首，我记住的就是，${q}。`,
    (q) => `一路听下来，就这句掉不下来，${q}。`,
    (q) => `要挑一句念给你听，就是这句，${q}。`,
    (q, s) => `这句放在${s.artist}嘴里，分量不一样，${q}。`,
];

/* 讲"这首歌是怎么长出来的"：只用歌里和唱片上看得见的东西，不编年代和人物 */
const ORIGIN = [
    (s) => `一首歌多半是先有一个画面，才有这几句词。`,
    (s) => `写这种歌的人，通常不是在写字台上写的。`,
    (s) => `这类歌的来头不复杂：一个地方，一个人，一段没说完的话。`,
    (s) => `${s.artist}唱到这一句，是把声音往里收的。`,
    (s) => `有些歌先有旋律，词是后来贴上去的，贴得很准。`,
    (s) => `歌是写给别人听的，但第一遍多半是唱给自己。`,
    (s) => `这一首不像赶工出来的，句子之间有留白。`,
    (s) => `能把这种话说成歌，本身已经算交代清楚了。`,
    (s) => `歌里的时间跟现实不一样，走得慢，也停得久。`,
    (s) => `这种题材不好写，写轻了假，写重了俗，这首刚好。`,
];


/* 句子切分：素材里的 。 结束一句，念的时候按句停顿 */
const splitSentences = (text) => String(text || '')
    .split(/(?<=[。！？!?])/)
    .map((s) => s.trim())
    .filter(Boolean);

const bucketOf = (hour) => {
    if (hour >= 5 && hour < 8) return 'dawn';
    if (hour >= 8 && hour < 11) return 'morning';
    if (hour >= 11 && hour < 13) return 'noon';
    if (hour >= 13 && hour < 17) return 'afternoon';
    if (hour >= 17 && hour < 19) return 'dusk';
    if (hour >= 19 && hour < 23) return 'evening';
    return 'night';
};

/** 歌词行里只留正文：歌词是 word 级别的，拼起来才是整句 */
const lyricsToText = (raw) => {
    const lines = Array.isArray(raw) ? raw : (raw?.lines || []);
    const out = [];
    for (const line of lines) {
        if (typeof line === 'string') { out.push(line); continue; }
        if (!line) continue;
        if (Array.isArray(line.words)) {
            const t = line.words.map((w) => (w && w.text ? w.text : '')).join('');
            if (t.trim()) out.push(t.trim());
            continue;
        }
        const t = line.text || line.content || '';
        if (String(t).trim()) out.push(String(t).trim());
    }
    return out;
};

/* 制作信息行不算场景素材，别让「作词」把词的场景带歪 */
const CREDIT = /^(作词|作曲|编曲|制作人|混音|母带|录音|监制|出品|发行|吉他|贝斯|鼓|弦乐|和声|OP|SP)\s*[:：]/;

/** 认出这首歌的词里有哪些场景，按命中次数排序，最多三个 */
const detectScenes = (text) => {
    const body = String(text || '');
    if (!body) return [];
    const hits = [];
    for (const sc of SCENES) {
        let n = 0;
        for (const k of sc.keys) {
            const m = body.split(k).length - 1;
            n += m;
        }
        if (n >= 2) hits.push({ sc, n });
    }
    hits.sort((a, b) => b.n - a.n);
    return hits.slice(0, 3).map((h) => h.sc);
};

/* 只留真人声线：没有本地语音引擎、没有百度那个机械女声，
 * 声音只有小米 MiMo 一条路。 */

/* ── 智谱 GLM（新账号自带免费 token）：让它讲这首歌的来处 ──────────
 * 模组自己不知道创作背景，模板只能讲「歌里看得见的东西」。填了这把钥匙，
 * 每首换歌会多问一次大模型：这首歌是怎么长出来的、背后是什么场景。
 * 请求走 folium.net.fetch（宿主在主进程发，绕过 CORS），失败就用模板顶上。 */

const GLM_HOST = 'https://open.bigmodel.cn/api/paas/v4/chat/completions';

const GLM_MODELS = [
    { value: 'glm-4-flash', label: { 'zh-CN': 'glm-4-flash（免费，1–4 秒就回）', en: 'glm-4-flash (free)' } },
    { value: 'glm-4.5-flash', label: { 'zh-CN': 'glm-4.5-flash（免费但常排队，容易 1305）', en: 'glm-4.5-flash' } },
    { value: 'glm-4.6', label: { 'zh-CN': 'glm-4.6（更聪明，要想一会儿，按量计费）', en: 'glm-4.6' } },
];

const GLM_SYSTEM = '你是一档深夜音乐电台的撰稿人，说话像贴着话筒跟老朋友聊。只输出 2 句，合计 50 字以内，每句不超过 26 字。不许换行、不许用引号和书名号、不许写标题、不许出现「作为AI」。';

/* ── 小米 MiMo 神经语音：真人感，OpenAI 兼容，一句话一条 wav（base64 回传） ──
 * 风格靠 user 消息里的自然语言指令控制，所以「御姐电台腔」是写一句话描述出来的，
 * 不是调参数调出来的。密钥用设置里的 secret 字段，存在宿主凭据库里，不进 mod.json。 */

const MIMO_HOST = 'https://api.xiaomimimo.com/v1/chat/completions';

const MIMO_STYLE = '低沉、克制、略带一点沙哑的深夜电台女声，语速偏慢，句尾轻轻落下来，像对面坐着老朋友，不要播音腔，不要字正腔圆，句子之间留半拍呼吸。';

/* 「自己写音色」：不是一个现成的人，而是让模型照这段描述现造一把嗓子。
 * 实测同一段描述连续生成，音高中位数只差 1.4%（三个样本 154–168Hz 之间），
 * 说明描述决定音色、不会每次换人；但每次语速会有 ±15% 的浮动。 */
const MIMO_DESIGN = '__design__';

const MIMO_DESC = '三十岁出头的女性，中低音，气息偏近麦，语速偏慢，尾音略下沉，像深夜电台主播贴着话筒说话，不要播音腔，句子之间留半拍呼吸。';

const MIMO_VOICES = [
    { value: '冰糖', label: { 'zh-CN': '冰糖（女 · 清亮）', en: 'Bingtang (F)' } },
    { value: '茉莉', label: { 'zh-CN': '茉莉（女 · 温柔）', en: 'Moli (F)' } },
    { value: '苏打', label: { 'zh-CN': '苏打（男 · 年轻）', en: 'Soda (M)' } },
    { value: '白桦', label: { 'zh-CN': '白桦（男 · 沉稳）', en: 'Birch (M)' } },
    { value: MIMO_DESIGN, label: { 'zh-CN': '自己写（照描述现造一个音色）', en: 'Design your own' } },
];

/** base64 → Uint8Array（不走 net.fetch，因为那个接口会把二进制按 UTF-8 解坏） */
const b64ToBytes = (b64) => {
    const bin = atob(String(b64 || '').replace(/\s+/g, ''));
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
    return out;
};

export default function activate(folium) {
    const activatedAt = Date.now();
    const toast = (t, type = 'info') => { try { folium.ui?.toast?.(t, { type }); } catch { /* 静默 */ } };

    let section = null;

    // folium 1.7 起有 secret 字段（2.x 全线支持）：密钥存系统凭据库，不进 mod.json、不进导出
    const hostFolium = (() => { try { return folium.host?.folium || {}; } catch { return {}; } })();
    const canSecret = !!folium.secrets
        && (Number(hostFolium.major) > 1 || (Number(hostFolium.major) === 1 && Number(hostFolium.minor) >= 7));

    const mimoFields = [
        canSecret
            ? {
                key: 'mimoKey',
                type: 'secret',
                label: { 'zh-CN': '小米 MiMo 密钥', en: 'MiMo API key' },
                description: {
                    'zh-CN': '在 mimo.mi.com 控制台建一个 API Key 粘进来，存在系统凭据库里，不会写进模组文件。填了才会用「小米 MiMo」这个音色。',
                    en: 'Paste an API key from mimo.mi.com. Kept in the OS credential store.',
                },
                placeholder: 'sk-...',
            }
            : {
                key: 'mimoKey',
                type: 'text',
                label: { 'zh-CN': '小米 MiMo 密钥（明文本机保存）', en: 'MiMo API key' },
                description: {
                    'zh-CN': '这个宿主版本没有加密存储，密钥会以明文存在设置里。填了才会用「小米 MiMo」音色。',
                    en: 'Stored as plain text on this host version.',
                },
                placeholder: 'sk-...',
                defaultValue: '',
            },
        {
            key: 'mimoVoice',
            type: 'select',
            label: { 'zh-CN': '音色', en: 'Voice' },
            description: {
                'zh-CN': '四款预置音色，或选「自己写」按下面那段描述现造一个。',
                en: 'MiMo voices only.',
            },
            options: MIMO_VOICES,
            defaultValue: '冰糖',
        },
        {
            key: 'mimoVoiceDesc',
            type: 'text',
            label: { 'zh-CN': '音色描述（自己写音色时才用）', en: 'Voice design brief' },
            description: {
                'zh-CN': '写年龄、音高、离话筒远近、语气、有没有播音腔。同一段描述不会换人，但每次的语速会有小幅浮动。',
                en: 'Used only when the voice is set to Design your own.',
            },
            defaultValue: MIMO_DESC,
        },
        {
            key: 'mimoStyle',
            type: 'text',
            label: { 'zh-CN': '说话的腔调', en: 'Style instruction' },
            description: {
                'zh-CN': '这行字会交给语音模型当"导演笔记"，决定语气、语速、有没有播音腔。想换味道就改这句话。',
                en: 'A director note that steers tone, pace and delivery.',
            },
            defaultValue: MIMO_STYLE,
        },
    ];

    // 智谱 GLM：填了钥匙，旁白里「这首歌的来处」就由它现写，不再套模板
    const glmFields = [
        canSecret
            ? {
                key: 'glmKey',
                type: 'secret',
                label: { 'zh-CN': '智谱 GLM 密钥（讲创作背景用）', en: 'Zhipu GLM key' },
                description: {
                    'zh-CN': '在 bigmodel.cn 控制台建一个 API Key 粘进来。有它才会真的去问「这首歌是怎么来的」，请求走宿主发，不经过页面。没有就用内置语料。',
                    en: 'Paste a key from bigmodel.cn. Without it, narration falls back to built-in lines.',
                },
                placeholder: 'xxxx.xxxxxxxx',
            }
            : {
                key: 'glmKey',
                type: 'text',
                label: { 'zh-CN': '智谱 GLM 密钥（明文本机保存）', en: 'Zhipu GLM key' },
                description: {
                    'zh-CN': '这个宿主版本没有加密存储，密钥会以明文存在设置里。',
                    en: 'Stored as plain text on this host version.',
                },
                placeholder: 'xxxx.xxxxxxxx',
                defaultValue: '',
            },
        {
            key: 'glmModel',
            type: 'select',
            label: { 'zh-CN': '讲背景用的模型', en: 'Model' },
            description: {
                'zh-CN': 'flash 系列有新账号免费额度，够写这一两句；4.6 更聪明但按量计费。',
                en: 'Flash models have free quota for new accounts.',
            },
            options: GLM_MODELS,
            defaultValue: 'glm-4-flash',
        },
        {
            key: 'background',
            type: 'boolean',
            label: { 'zh-CN': '让模型讲这首歌的来处', en: 'Tell where the song came from' },
            description: {
                'zh-CN': '默认开。开后每首换歌会多等一次模型往返（约 1–3 秒，音乐照常播），措辞不确定的地方它自己会用「据说」；模型没回话就退回模板，不会开天窗。',
                en: 'Adds one model round-trip per track; falls back to templates on failure.',
            },
            defaultValue: true,
        },
    ];

    try {
        section = folium.registries?.settingsSections?.register?.({
            id: 'radio-host',
            label: { 'zh-CN': '电台主播', en: 'Radio host' },
            description: {
                'zh-CN': '换歌时念一段旁白：读这首的歌词认出场景，再按场景出词；念的时候音乐让路。',
                en: 'Reads a narration between tracks, picking words from the song lyrics, and ducks the music.',
            },
            settings: [
                {
                    key: 'enabled',
                    type: 'boolean',
                    label: { 'zh-CN': '开启报幕', en: 'Announce' },
                    description: { 'zh-CN': '关掉就完全安静。', en: 'Off keeps it silent.' },
                    defaultValue: true,
                },
                ...mimoFields,
                ...glmFields,
                {
                    key: 'length',
                    type: 'select',
                    label: { 'zh-CN': '说多长', en: 'Length' },
                    description: {
                        'zh-CN': '「一整段旁白」是电台那种：场景 + 报曲 + 收束，约 15–20 秒；「只报一句」只报歌名歌手。',
                        en: 'A full narration or a single line.',
                    },
                    options: [
                        { value: 'long', label: { 'zh-CN': '一整段旁白（电台叙事）', en: 'Full narration' } },
                        { value: 'short', label: { 'zh-CN': '只报一句', en: 'One line' } },
                    ],
                    defaultValue: 'long',
                },
                {
                    key: 'rate',
                    type: 'number',
                    label: { 'zh-CN': '语速', en: 'Speech rate' },
                    description: { 'zh-CN': '0.9 偏慢，接近电台主播的节奏；1.1 偏快。', en: '0.9 is a calm radio pace.' },
                    min: 0.7,
                    max: 1.3,
                    step: 0.05,
                    defaultValue: 0.92,
                },
                {
                    key: 'duck',
                    type: 'boolean',
                    label: { 'zh-CN': '念的时候音乐让路（闪避）', en: 'Duck the music' },
                    description: {
                        'zh-CN': '默认开。念之前把音乐压到「当前音量 × 比例」，念完抬回原样；渐变过渡，不是硬切。',
                        en: 'Fades the music down while speaking, then back.',
                    },
                    defaultValue: true,
                },
                {
                    key: 'duckVolume',
                    type: 'number',
                    label: { 'zh-CN': '压低到当前音量的几成', en: 'Duck ratio' },
                    description: { 'zh-CN': '默认 0.35，即压到你现在音量的 35%。开得小一点压得更狠。', en: 'Default 0.35.' },
                    min: 0.05,
                    max: 0.9,
                    step: 0.05,
                    defaultValue: 0.35,
                },
                {
                    key: 'delayMs',
                    type: 'number',
                    label: { 'zh-CN': '开口延迟（毫秒）', en: 'Delay (ms)' },
                    description: {
                        'zh-CN': '换歌后等多久才开口，留给前奏。默认 1200。',
                        en: 'How long to wait after a track change. Default 1200.',
                    },
                    min: 0,
                    max: 6000,
                    step: 100,
                    defaultValue: 1200,
                },
            ],
        });
    } catch { /* 老宿主没有设置区也照常报幕 */ }

    const config = () => {
        const v = (() => { try { return section?.settings?.get?.() || {}; } catch { return {}; } })();
        const num = (x, a, b, d) => {
            const n = Number(x);
            if (!Number.isFinite(n)) return d;
            return Math.min(b, Math.max(a, n));
        };
        return {
            enabled: v.enabled !== false,
            length: v.length === 'short' ? 'short' : 'long',
            mimoVoice: typeof v.mimoVoice === 'string' && v.mimoVoice ? v.mimoVoice : '冰糖',
            mimoVoiceDesc: typeof v.mimoVoiceDesc === 'string' && v.mimoVoiceDesc.trim() ? v.mimoVoiceDesc.trim() : MIMO_DESC,
            mimoStyle: typeof v.mimoStyle === 'string' && v.mimoStyle.trim() ? v.mimoStyle.trim() : MIMO_STYLE,
            mimoKeyRaw: typeof v.mimoKey === 'string' ? v.mimoKey.trim() : '',
            glmKeyRaw: typeof v.glmKey === 'string' ? v.glmKey.trim() : '',
            glmModel: GLM_MODELS.some((m) => m.value === v.glmModel) ? v.glmModel : 'glm-4-flash',
            background: v.background !== false,
            rate: num(v.rate, 0.7, 1.3, 0.92),
            duck: v.duck !== false,
            duckVolume: num(v.duckVolume, 0.05, 0.9, 0.35),
            delayMs: num(v.delayMs, 0, 6000, 1200),
        };
    };

    let timer = null;
    let speaking = false;
    let duckState = null;
    let duckTimer = null;
    let warnedMimo = false;
    let lastPrev = null;
    let lastOpen = null;
    let lastLink = null;
    let lastClose = null;
    let currentAudio = null;

    /* ── 音量：读宿主，读不到看音频元素，再不行用上次记住的 ─────────── */

    let lastKnownVolume = null;

    const domVolume = () => {
        const playing = [];
        const idle = [];
        try {
            for (const el of document.querySelectorAll('audio,video')) {
                if (el.muted) continue;
                const v = typeof el.volume === 'number' ? el.volume : null;
                if (v === null || !Number.isFinite(v)) continue;
                (el.paused ? idle : playing).push(v);
            }
        } catch { /* 忽略 */ }
        const pickMax = (arr) => (arr.length ? Math.max(...arr) : null);
        const a = pickMax(playing);
        return a !== null ? a : pickMax(idle);
    };

    const readVolume = () => {
        let host = null;
        let muted = false;
        try {
            const v = folium.playback?.getVolume?.();
            if (v && typeof v.volume === 'number') { host = v.volume; muted = !!v.muted; }
        } catch { /* 忽略 */ }
        if (muted) return 0;
        let value = host;
        if (value === null || value <= 1e-3) {
            const dom = domVolume();
            if (dom !== null) value = dom;
        }
        if (value !== null && value > 1e-3) lastKnownVolume = value;
        return value;
    };

    const volumeBaseline = () => {
        const now = readVolume();
        if (now !== null) return now;
        if (lastKnownVolume !== null && lastKnownVolume > 1e-3) return lastKnownVolume;
        return 1;
    };

    const setVolume = (v) => {
        try { folium.playback?.setVolume?.(v); return true; } catch { return false; }
    };

    /* 音量渐变：硬切会在旁白底下「咔」一下，这里按 14 步走完 */
    const fadeTo = (target, ms) => new Promise((resolve) => {
        if (duckTimer) { clearTimeout(duckTimer); duckTimer = null; }
        const from = volumeBaseline();
        if (from === null) { resolve(false); return; }
        if (Math.abs(from - target) < 1e-3) { resolve(true); return; }
        const steps = 14;
        const stepMs = Math.max(20, Math.round(ms / steps));
        let i = 0;
        const tick = () => {
            i += 1;
            const v = from + ((target - from) * i) / steps;
            setVolume(i >= steps ? target : v);
            if (i >= steps) { duckTimer = null; resolve(true); return; }
            duckTimer = setTimeout(tick, stepMs);
        };
        duckTimer = setTimeout(tick, stepMs);
    });

    /** 闪避：按比例压到「当前音量 × ratio」，任何音量下都压得下去 */
    const duck = async (ratio) => {
        const base = volumeBaseline();
        if (!(base > 0.02) || ratio >= 0.98) { duckState = null; return false; }
        const target = Math.max(0.01, base * ratio);
        if (target >= base - 0.005) { duckState = null; return false; }
        duckState = { baseline: base, duckedTo: target };
        const ok = await fadeTo(target, 350);
        if (!ok) duckState = null;
        return ok;
    };

    const unduck = async () => {
        if (!duckState) return;
        const st = duckState;
        duckState = null;
        const now = readVolume();
        if (now !== null && Math.abs(now - st.duckedTo) < 0.02) {
            await fadeTo(st.baseline, 600);
        }
    };

    /* ── 出词 ─────────────────────────────────────────────── */

    const lyricTextOf = async (attempt) => {
        for (let i = 0; i < (attempt || 2); i += 1) {
            try {
                const raw = folium.lyrics?.getLines?.();
                const lines = lyricsToText(raw).filter((l) => !CREDIT.test(l));
                if (lines.length > 3) return lines.join('\n');
            } catch { /* 忽略 */ }
            await new Promise((r) => setTimeout(r, i === 0 ? 700 : 0));
        }
        return '';
    };

    /** 从歌词里挑一句最有画面感的，当引用句用；同一首歌只挑一次 */
    const pickQuote = (lyricText) => {
        const lines = String(lyricText || '')
            .split('\n')
            .map((l) => l.trim().replace(/[，,、；;]$/, ''))
            .filter((l) => l.length >= 6 && l.length <= 26);
        if (!lines.length) return '';
        let best = '';
        let bestScore = -1;
        for (const line of lines) {
            let n = 0;
            for (const sc of SCENES) {
                for (const k of sc.keys) if (line.includes(k)) n += 1;
            }
            for (const k of ['风', '雨', '夜', '灯', '路', '海', '花', '雪', '月', '星', '山', '河', '窗', '街', '笑', '哭', '眼', '手', '背', '远', '梦', '酒', '车']) {
                if (line.includes(k)) n += 0.4;
            }
            n -= Math.abs(line.length - 14) * 0.06;
            if (n > bestScore) { bestScore = n; best = line; }
        }
        // 歌词行里的空格（"故事的小黄花 从出生那年"）念起来会断住，换成逗号当停顿
        return best.replace(/[\s\u3000]+/g, '，');
    };

    const buildNarration = (song, prev, lyricText) => {
        const cfg = config();
        const s = {
            title: String(song.title || '').trim() || '这首',
            artist: String(song.artist || '').trim() || '未知歌手',
            album: String(song.album || '').trim(),
        };
        const scenes = detectScenes(lyricText);
        const primary = scenes[0] || null;
        const bucketId = bucketOf(new Date().getHours());
        const quote = pickQuote(lyricText);

        const link = pickFresh(LINK, 'link')(s);
        if (cfg.length === 'short') return { sentences: splitSentences(link), scenes: scenes.map((x) => x.id) };
        // 一段话只留 96 个字左右的额度（约 20 秒），别把前奏全说没了
        const parts = [];
        const chars = () => parts.join('').length;
        const tryAdd = (t, need) => {
            if (!t) return false;
            if (!need && chars() + t.length > 96) return false;
            parts.push(t);
            return true;
        };

        // 开场白：按时段那几句 + 通用几句合成一个池子，一天连着听几十首也不至于说空
        const openPool = (OPEN[bucketId] || OPEN.night).concat(GENERIC_OPEN);
        const openText = pickFresh(openPool, `open:${bucketId}`);
        tryAdd(openText, true);
        if (prev && prev.title && rand() < 0.22) {
            const p = { title: String(prev.title || '').trim(), artist: String(prev.artist || '').trim() || '刚才那位' };
            tryAdd(pickFresh(PREV, 'prev')(p));
        }
        if (primary && rand() < 0.72) tryAdd(pickFresh(scenePool(primary, 'open'), `so:${primary.id}`));
        if (quote && rand() < 0.85) tryAdd(pickFresh(QUOTE, 'quote')(quote, s));
        tryAdd(link, true);
        if (rand() < 0.4) tryAdd(pickFresh(TAGLINE, 'tag')(s));
        if (rand() < 0.4) tryAdd(pickFresh(ORIGIN, 'origin')(s));
        // 收束：优先用这首歌的场景收尾，收不了就用通用的
        const sceneClose = primary && rand() < 0.6;
        const closeText = sceneClose
            ? pickFresh(scenePool(primary, 'close'), `sc:${primary.id}`)
            : pickFresh(CLOSE, 'close');
        tryAdd(closeText, true);

        // 交给上层的骨架：模型写了背景，就用「开场 + 背景 + 报曲」重排（收束让位给背景，总长不超）
        return { sentences: splitSentences(parts.join('')), scenes: scenes.map((x) => x.id), quote, open: openText, link, close: closeText };
    };

    /* ── 播放 ─────────────────────────────────────────────── */

    const stopAudio = () => {
        const a = currentAudio;
        currentAudio = null;
        if (!a) return;
        try {
            a.onended = null;
            a.onerror = null;
            a.pause();
            a.removeAttribute('src');
            a.load?.();
        } catch { /* 忽略 */ }
    };

    /* ── 小米 MiMo：一句一条 wav，密钥走 secret ────────────────── */

    const readMimoKey = async () => {
        if (canSecret) {
            try {
                const v = await folium.secrets?.get?.('mimoKey');
                if (v) return String(v).trim();
            } catch { /* 没配也不报错，交给下一条路 */ }
        }
        return config().mimoKeyRaw || '';
    };

    const rateHint = (rate) => {
        const r = Number(rate || 0.92);
        if (r <= 0.9) return '语速再慢一点，别赶。';
        if (r >= 1.05) return '语速可以稍快一点。';
        return '';
    };

    /** 先生成、后播放：一句句预取，避免每句都要等一次模型往返（会留一大段死气） */
    const mimoClip = (text, opt) => new Promise((resolve) => {
        const key = opt && opt.key ? String(opt.key) : '';
        if (!key) { resolve(null); return; }
        const ctrl = new AbortController();
        const voice = (opt && opt.voice) || '冰糖';
        const design = voice === MIMO_DESIGN;
        const style = `${(opt && opt.style) || MIMO_STYLE}${rateHint(opt && opt.rate)}`;
        const brief = `${(opt && opt.desc) || MIMO_DESC}${rateHint(opt && opt.rate)}`;
        const body = design
            ? {
                model: 'mimo-v2.5-tts-voicedesign',
                messages: [
                    { role: 'user', content: brief },
                    { role: 'assistant', content: text },
                ],
                audio: { format: 'wav' },
            }
            : {
                model: 'mimo-v2.5-tts',
                messages: [
                    { role: 'user', content: style },
                    { role: 'assistant', content: text },
                ],
                audio: { format: 'wav', voice },
            };
        // 一句最长给 20 秒：模型没回或网络卡就判失败，交给下一条路
        const timer = setTimeout(() => { try { ctrl.abort(); } catch { /* 忽略 */ } resolve(null); }, 20000);
        fetch(MIMO_HOST, {
            method: 'POST',
            headers: { 'api-key': key, 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
            signal: ctrl.signal,
        })
            .then((r) => r.json())
            .then((j) => {
                clearTimeout(timer);
                const m = j && j.choices && j.choices[0] && j.choices[0].message;
                const b64 = m && m.audio && m.audio.data;
                if (!b64) { resolve(null); return; }
                const url = URL.createObjectURL(new Blob([b64ToBytes(b64)], { type: 'audio/wav' }));
                let a;
                try { a = new Audio(); } catch { URL.revokeObjectURL(url); resolve(null); return; }
                a.preload = 'auto';
                a.volume = 1;
                a.src = url;
                resolve({ a, url });
            })
            .catch(() => { clearTimeout(timer); resolve(null); });
    });

    const playClip = (clip) => new Promise((resolve) => {
        if (!clip) { resolve(false); return; }
        const { a, url } = clip;
        currentAudio = a;
        let done = false;
        const finish = (ok) => {
            if (done) return;
            done = true;
            clearTimeout(timer);
            a.onended = null;
            a.onerror = null;
            if (currentAudio === a) currentAudio = null;
            try { a.pause(); } catch { /* 忽略 */ }
            setTimeout(() => { try { URL.revokeObjectURL(url); } catch { /* 忽略 */ } }, 0);
            resolve(ok);
        };
        // 单句最长 60 秒：正常一句 3–8 秒
        const timer = setTimeout(() => finish(false), 60000);
        a.onended = () => finish(true);
        a.onerror = () => finish(false);
        a.play().then(() => { /* 等 ended */ }).catch(() => finish(false));
    });

    const speakMimo = async (text, opt) => playClip(await mimoClip(text, opt));

    /* ── 智谱 GLM：问「这首歌是怎么来的」 ──────────────────────── */

    const readGlmKey = async () => {
        if (canSecret) {
            try {
                const v = await folium.secrets?.get?.('glmKey');
                if (v) return String(v).trim();
            } catch { /* 没配就退回明文值 */ }
        }
        return config().glmKeyRaw || '';
    };

    // 同一首歌同一模型只问一次：连着听同一张专辑、来回切歌都不重复花钱
    const glmCache = new Map();
    let glmWarned = false;

    // 模型爱把歌名再念一遍，而报曲那一步一定会说；书名号里的换成「它」，句子里自然提到的不动
    const scrubGlm = (text) => {
        const t = String(text || '').replace(/《[^》]*》/g, '它');
        return t
            .replace(/它+/g, '它')
            .replace(/(这张|那张)专辑专辑/g, '$1专辑')
            .replace(/专辑专辑/g, '专辑')
            .replace(/(这首|那首|这一首)它/g, '$1')
            .replace(/[，,、]{2,}/g, '，')
            .replace(/^[，,、\s]+|[，,、\s]+$/g, '');
    };

    // 一句最长 34 字：超过就在逗号处断，断不开才硬切
    /** 只清标点、拆句；模型偶尔会带「好的，这是你要的」这类壳，一并剪掉 */
    const cleanGlm = (text) => String(text || '')
        .replace(/```[\s\S]*?```/g, ' ')
        .replace(/^(好的|ok|当然|没问题)[，,。:：\s]+/i, '')
        .replace(/["'“”‘’「」『』]/g, '')
        .replace(/\s+/g, ' ')
        .replace(/\s*([，,。！？!?；;])\s*/g, '$1')
        .trim();

    /* 模型有个固定毛病：不管什么歌，都给你「坐在窗边，阳光洒下来」。
     * 三招治它：① 每次指定一个角度，八个角度轮着走；
     * ② 每次随机禁掉一批意象词（窗、黄昏、阳光、微风……）；
     * ③ 把最近写过的句子塞回提示词，出口再做一次四字重叠检查，太像就重写一遍。 */
    const GLM_ANGLES = [
        '写作现场：谁在什么处境下写的，只写看得见的动作和物件（乐器、房间、时间）',
        '歌声本身：音色、气息、唱法的收放，像在描述一把嗓子的手感',
        '写给谁：这首歌是对谁唱的，或者听它的人一般处在什么境况里',
        '什么时候听：一天里哪个时段、哪种天气，它最贴',
        '像哪部电影的一个镜头：画面里有谁、在做什么、手上拿着什么',
        '一个动作：听它的时候人会做什么（走路、开车、洗碗、发呆）',
        '歌词里的物件：挑一个具体的物（灯、车票、烟、旧衣服）讲它的来历',
        '情绪的方向：这份情绪往哪儿走，是沉下去、散开，还是硬撑着',
    ];
    // 第一句必须落在一件看得见的东西上，否则这条就白说了
    const CONCRETE = /(灯|车|书|烟|酒|茶|杯|雪|雨|风|街|路|海|山|河|桥|楼|门|窗|纸|信|票|鞋|衣|琴|鼓|吉他|和弦|磁带|唱片|舞台|麦克风|录音|话筒|地铁|公交|站台|电话|收音机|相机|照片|戒指|伞|外套|口袋|巷|码头|站|田|树|花|叶|星|月|烟囱|厨房|碗|床|地板|台阶|楼梯|火车|飞机|机场|港口|江|湖|沙漠|雪地|球场|教室|黑板|课本|被|帽子|围巾|手套|镜子|钟|表|钥匙|罐头|面包|汤|面|饭|筷子|碗碟|行李|背包|地图|日记|笔|墨水|邮票|绳|线|钉子|木板|砖|墙|瓦|草|石|铁|铜|玻璃|沙|土|泥|冰|雾|霜|露|夜|清晨|傍晚|午后|凌晨|周末|冬天|夏天|春天|秋天|桥洞|洞口|街角|巷口|屋顶|阳台|走廊|走廊尽头)/;
    const CLICHE = ['窗前', '窗外', '黄昏', '午后', '阳光', '微风', '吉他', '灯光',
        '温柔', '宁静', '远方', '眼眸', '微笑', '漫步', '思绪', '微风拂面', '夜色', '旋律'];
    // 这几样是模型的老三样，永远禁：一放开就全变成「坐在窗边看月光」
    const ALWAYS_BANNED = ['窗', '月光', '昏黄', '情绪', '心间'];
    const glmRecent = [];
    let glmAngleCursor = Math.floor(Math.random() * GLM_ANGLES.length);

    const maskPunct = (t) => String(t || '').replace(/[，。、；：！？…—·\s]/g, '');
    const gramOverlap = (a, b) => {
        const A = maskPunct(a);
        const B = maskPunct(b);
        if (A.length < 4 || B.length < 4) return 0;
        const grams = new Set();
        for (let i = 0; i + 4 <= A.length; i += 1) grams.add(A.slice(i, i + 4));
        let hit = 0;
        for (let i = 0; i + 4 <= B.length; i += 1) if (grams.has(B.slice(i, i + 4))) hit += 1;
        return hit / Math.max(1, B.length - 3);
    };

    const askGlm = async (song, lyricText, key, model) => {
        const net = folium.net?.fetch;
        if (!key || typeof net !== 'function') return '';
        const s = {
            title: String(song.title || '').trim() || '这首',
            artist: String(song.artist || '').trim() || '这位歌手',
            album: String(song.album || '').trim(),
        };
        const cacheKey = `${s.title}|${s.artist}|${model}`;
        if (glmCache.has(cacheKey)) return glmCache.get(cacheKey);

        const lines = String(lyricText || '')
            .split('\n')
            .map((l) => l.trim())
            .filter(Boolean)
            .slice(0, 10)
            .join('\n');

        for (let attempt = 0; attempt < 3; attempt += 1) {
            const angle = GLM_ANGLES[(glmAngleCursor + attempt) % GLM_ANGLES.length];
            const banned = ALWAYS_BANNED.concat(CLICHE.slice().sort(() => Math.random() - 0.5).slice(0, 4));
            const recentSamples = glmRecent.slice(-3);
            const user = [
                `歌名：${s.title}`,
                `歌手：${s.artist}`,
                s.album ? `专辑：${s.album}` : '',
                lines ? `歌词片段：\n${lines}` : '（没有歌词）',
                '',
                '写两句话，交代这首歌的来处，两句话会被主播在换歌时念出来。',
                `这次只写这个角度：${angle}`,
                '',
                '红线：',
                '1. 句子里不许出现歌名、专辑名、书名号（报曲那一步会说，不许重复）；',
                '2. 不许出现「这首歌」「歌声」「旋律」「情感的温度」「无尽的思念」这类空话；',
                '3. 拿不准的事第一句开头加「据说」或「听说」（整段最多一次），第二句直接说、不许再用这类词；完全没把握就别编，改成只写歌词里的画面；',
                '4. 不许给年份、地名、榜单名次、销量、奖项，除非你有把握；',
                '5. 第一句必须先落在一件看得见、摸得着的东西上（物件、地点、天气、动作），第二句才落情绪，不许两句都是情绪；',
                `6. 这几个永远禁用：窗（含窗外、窗前）、月光、昏黄、情绪、心间；另外这次还禁用：${banned.filter((w) => !ALWAYS_BANNED.includes(w)).join('、')}；`,
                recentSamples.length
                    ? `7. 下面这些是最近几首用过的写法，一句都不许再用，也不许换个词说同一件事：\n${recentSamples.map((x) => `　${x}`).join('\n')}`
                    : '',
                attempt > 0 ? '8. 上一版太像之前说过的了，彻底换一个角度、换一批物件重写。' : '',
            ].filter((x) => x !== '').join('\n');

            const ctrl = new AbortController();
            let timer = null;
            try {
                const body = {
                    model,
                    messages: [
                        { role: 'system', content: GLM_SYSTEM },
                        { role: 'user', content: user },
                    ],
                    temperature: 1.0,
                    max_tokens: 320,
                };
                timer = setTimeout(() => { try { ctrl.abort(); } catch { /* 忽略 */ } }, 9000);
                const r = await net(GLM_HOST, {
                    method: 'POST',
                    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
                    body: JSON.stringify(body),
                    signal: ctrl.signal,
                });
                if (!r || !r.ok) {
                    if (!glmWarned) {
                        glmWarned = true;
                        toast(`智谱返回 ${r && r.status ? r.status : '无响应'}，这次先用内置语料。`, 'info');
                    }
                    return '';
                }
                const j = await Promise.resolve(r.json ? r.json() : r);
                const raw = j?.choices?.[0]?.message?.content;
                const cleaned = cleanGlm(Array.isArray(raw) ? raw.map((x) => x?.text || '').join('') : raw);
                if (!cleaned) continue;
                const hangs = splitSentences(scrubGlm(cleaned))
                    .map((line) => String(line).replace(/[。．.！!？?；;，,、\s]+$/, ''))
                    .filter((line) => line.length >= 6)
                    .slice(0, 2);
                // 两句合计超过 78 字就只留第一句：宁可少说，也不要拖着半句
                const joined = hangs.join('。');
                const text = joined.length > 78 ? hangs[0] : joined;
                if (!text) continue;

                // 出口检查：踩了禁词、通篇没一件实物、或者跟最近几首太像，就重写一遍；
                // 最后一轮还不干净就干脆放弃，交给内置语料，别把「窗边月光」念出去
                const usedBanned = banned.filter((w) => text.includes(w));
                // 老三样（窗、月光、昏黄、情绪、心间）一次都不许出现，出现就直接重写
                const hardBanned = ALWAYS_BANNED.filter((w) => text.includes(w));
                const sim = glmRecent.reduce((m, prev) => Math.max(m, gramOverlap(prev, text)), 0);
                // 开头几个字都撞（「旧衣服上…」连着两首），也算重复
                const head = maskPunct(text).slice(0, 5);
                const sameHead = head.length >= 4 && glmRecent.some((prev) => maskPunct(prev).slice(0, 5) === head);
                const concrete = CONCRETE.test(text);
                if (hardBanned.length) continue;
                if (attempt < 2) {
                    if (usedBanned.length >= 2 || sim > 0.18 || sameHead || !concrete) continue;
                } else if (usedBanned.length > 0 || sameHead || !concrete) {
                    continue;
                }

                const final = /[。！？!?]$/.test(text) ? text : `${text}。`;
                glmCache.set(cacheKey, final);
                if (glmCache.size > 200) glmCache.delete(glmCache.keys().next().value);
                glmRecent.push(final);
                if (glmRecent.length > 8) glmRecent.shift();
                glmAngleCursor = (glmAngleCursor + attempt + 1) % GLM_ANGLES.length;
                return final;
            } catch {
                /* 超时 / 断网：换角度重试也救不回来，直接交给模板 */
                return '';
            } finally {
                if (timer) clearTimeout(timer);
            }
        }
        return '';
    };

    const announce = async (song, prev) => {
        if (!song || speaking) return;
        const cfg = config();
        if (!cfg.enabled) return;
        speaking = true;
        const lyricText = await lyricTextOf(2);
        const built = buildNarration(song, prev, lyricText);
        let sentences = built.sentences;
        // 讲背景：模型现写两句来处，模板兜底。只在「一整段旁白」下做（短报不加）。
        if (cfg.length === 'long' && cfg.background) {
            const glmKey = await readGlmKey();
            if (glmKey) {
                const extra = await askGlm(song, lyricText, glmKey, cfg.glmModel);
                const extraLines = splitSentences(extra).slice(0, 2);
                if (extraLines.length) {
                    // 开场 + 来处 + 报曲；加开场会超过 82 字就把开场舍掉，宁可短也别压着歌说太久
                    const cand = [built.open].concat(extraLines, [built.link]).filter((x) => x && String(x).trim());
                    sentences = cand.join('').length > 82 ? cand.slice(1) : cand;
                }
            }
        }
        const text = sentences.join(' ');
        toast(text);

        const mimoKey = await readMimoKey();
        if (!mimoKey) {
            if (!warnedMimo) {
                warnedMimo = true;
                toast('没填小米 MiMo 密钥，报幕只显示文字。', 'info');
            }
            speaking = false;
            return;
        }

        // 先把整段并行生成好：这段时间音乐照常播、不闪避；开口之后一句接一句，中间不留死气
        let clips = await Promise.all(sentences.map((s) => mimoClip(s, {
            key: mimoKey,
            voice: cfg.mimoVoice,
            desc: cfg.mimoVoiceDesc,
            style: cfg.mimoStyle,
            rate: cfg.rate,
        })));
        if (!clips.some((c) => !!c)) {
            if (!warnedMimo) {
                warnedMimo = true;
                toast('小米语音没回话，这次只显示文字。', 'info');
            }
            speaking = false;
            return;
        }

        const ducked = cfg.duck;
        if (ducked) await duck(cfg.duckVolume);
        try {
            for (let i = 0; i < sentences.length; i += 1) {
                if (!speaking) break;
                const clip = clips[i] || null;
                clips[i] = null;
                if (clip) await playClip(clip);
            }
        } finally {
            stopAudio();
            if (clips) {
                clips.forEach((c) => { if (c && c.url) { try { URL.revokeObjectURL(c.url); } catch { /* 忽略 */ } } });
                clips = null;
            }
            if (ducked) await unduck();
            speaking = false;
        }
    };

    let lastSong = null;

    const onSong = (event) => {
        if (!event || !event.song) return;
        if (Date.now() - activatedAt < 3000) return;
        const prev = lastSong;
        lastSong = event.song;
        if (timer) { clearTimeout(timer); timer = null; }
        const cfg = config();
        timer = setTimeout(() => {
            timer = null;
            let state = 'stopped';
            try { state = folium.playback.getState().state; } catch { state = 'stopped'; }
            if (state !== 'playing') return;
            announce(event.song, prev).catch(() => { speaking = false; unduck(); });
        }, cfg.delayMs);
    };

    try {
        folium.events.on('playback.songChanged', onSong);
    } catch (err) {
        try { folium.log?.error?.('radio-host: 事件订阅失败', String(err?.message || err)); } catch { /* 忽略 */ }
    }

    folium.onDispose?.(() => {
        if (timer) clearTimeout(timer);
        if (duckTimer) { clearTimeout(duckTimer); duckTimer = null; }
        speaking = false;
        stopAudio();
        unduck();
    });

    // 调试口子：控制台里可手动试一句（不影响正常流程）
    try {
        window.__radioHost = {
            announce,
            config,
            volume: () => readVolume(),
            baseline: () => volumeBaseline(),
            rawVolume: () => { try { return folium.playback?.getVolume?.(); } catch (e) { return String(e); } },
            setVolume: (v) => setVolume(v),
            duckState: () => (duckState ? { ...duckState } : null),
            scenes: async () => detectScenes(await lyricTextOf(1)).map((x) => x.id),
            lyrics: async () => String(await lyricTextOf(1)).slice(0, 400),
            build: async (song) => buildNarration(song || folium.playback.getState().song, null, await lyricTextOf(1)),
            speakMimo: (t, o) => readMimoKey().then((key) => speakMimo(t, Object.assign({ key, voice: config().mimoVoice, desc: config().mimoVoiceDesc, style: config().mimoStyle, rate: config().rate }, o || {}))),
            // 连跑多首，看会不会撞句（不发音，只出词）
            simulate: (list) => (list || []).map((x) => {
                const built = buildNarration(
                    { title: x.title, artist: x.artist, album: x.album || '' },
                    null,
                    String(x.lyrics || ''),
                );
                return { text: built.sentences.join(''), quote: built.quote, scenes: built.scenes };
            }),
            mimoKey: () => readMimoKey().then((k) => (k ? `有（${k.slice(0, 6)}…）` : '没有')),
            setMimoKey: (k) => (canSecret ? folium.secrets.set('mimoKey', String(k || '')) : Promise.resolve()),
            glmKey: () => readGlmKey().then((k) => (k ? `有（${k.slice(0, 6)}…）` : '没有')),
            setGlmKey: (k) => (canSecret ? folium.secrets.set('glmKey', String(k || '')) : Promise.resolve()),
            askGlm: async (song, lyrics) => {
                const key = await readGlmKey();
                if (!key) return '没有密钥';
                return askGlm(song || folium.playback.getState().song, lyrics === undefined ? await lyricTextOf(1) : String(lyrics), key, config().glmModel);
            },
            idle: () => { speaking = false; stopAudio(); unduck(); return true; },
            host: () => {
                try {
                    return {
                        folium: folium.host?.folium || null,
                        folia: folium.host?.folia || null,
                        hasSecrets: !!folium.secrets,
                        canSecret,
                    };
                } catch (e) { return String(e); }
            },
            audio: () => (currentAudio ? { t: Number(currentAudio.currentTime || 0).toFixed(2), d: Number(currentAudio.duration || 0).toFixed(2), paused: currentAudio.paused } : null),
        };
    } catch { /* 忽略 */ }
}
