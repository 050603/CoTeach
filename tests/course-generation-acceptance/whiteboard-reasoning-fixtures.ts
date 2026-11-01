import type { GeneratedSlideContent, SceneOutline } from '@openmaic/lib/types/generation';
import type { NarrationModuleOutput } from '@openmaic/lib/generation/action-binding-types';

/** Original, isolated teaching examples. They never identify a real classroom. */
export const WHITEBOARD_REASONING_FIXTURES = [
  {
    id: 'formula-derivation', title: '等差数列求和为什么要除以二', representation: 'formula-derivation',
    source: '等差数列有 n 项，n 是正整数。首项 a₁，末项 aₙ。正序与倒序的两份和逐项相加，每一对都是 a₁+aₙ，共 n 对。因此 2Sₙ=n(a₁+aₙ)，两边除以 2 得到 Sₙ=n(a₁+aₙ)/2。倒序不会改变同一组数的总和。',
    slide: ['等差数列求和', '结论：Sₙ=n(a₁+aₙ)/2'],
    speech: [
      '先看这页的求和公式。最容易混淆的是为什么最后要除以二，我们把这个过程写出来。',
      '已知等差数列共有正整数n项，首项是a₁，末项是aₙ。先写出正序的和，Sₙ等于a₁一直加到aₙ。',
      '再把同一组数倒过来写一份。倒序没有改变总和，所以第二行也等于Sₙ。',
      '把两行对应位置相加。每一对都是a₁加aₙ，一共有n对，所以得到2Sₙ等于n乘以a₁加aₙ。',
      '刚才算的是两份相同的和。为了只留一份，两边都除以二，就得到Sₙ等于n乘以a₁加aₙ再除以二。',
      '回到幻灯片。除以二来自两份和，而n来自配对的数量。',
    ],
    requiredSourceFacts: ['n', '2'],
  },
  {
    id: 'worked-example', title: '方程中先去括号还是先除', representation: 'worked-example',
    source: '求解 3(x−2)=12。等式两边同除以非零数 3，得到 x−2=4；等式两边同加 2，得到 x=6。把 x=6 代回原方程，3(6−2)=12，左右相等。两边必须进行相同的运算。',
    slide: ['求解 3(x−2)=12', '每次对等式两边作相同运算'],
    speech: [
      '请看这道方程。我们用板书把每次操作的理由保留下来。',
      '先写原方程，三乘以x减二，等于十二。我们的目标是让x单独留在一边。',
      '括号外乘了三，因此两边同除以非零数三。左边剩下x减二，右边是四。',
      '现在x旁边减了二。为了抵消这个减二，两边同时加二，于是得到x等于六。',
      '代回原式检查，三乘以六减二，结果是十二，左右确实相等。',
      '回到题目。每一步都有相同的两边操作，也有对应的理由。',
    ],
    requiredSourceFacts: ['3', '12', '6'],
  },
  {
    id: 'causal-process', title: '温控为何需要循环检测', representation: 'causal-process',
    source: '简化温控器每次读取当前温度 T，并与目标温度 60℃ 比较。T<60℃ 时启动加热，等待一秒后再次读取温度并判断；T≥60℃ 时停止加热并结束本次控制。加热分支返回读取温度，不能直接连接到停止分支。为本教学模型不讨论热惯性。',
    slide: ['目标温度：60℃', '检测当前温度，再决定是否继续加热'],
    speech: [
      '这个温控任务的难点是判断以后走哪条路，以及什么时候再检查。我们画清楚实际的控制关系。',
      '先保留目标温度六十摄氏度，再读取当前温度T。',
      '接着判断T是否小于六十。条件成立时启动加热，等待一秒。',
      '等待以后要回到读取温度，再用新温度判断；这条返回关系就是循环，不能直接跳到停止。',
      '条件不成立，就是T大于或等于六十，这时停止加热，结束本次控制。',
      '回到幻灯片。循环更新判断依据，两个条件分支各有自己的去向。',
    ],
    requiredSourceFacts: ['60', 'T'],
  },
  {
    id: 'concept-contrast', title: '正方形与长方形的包含关系', representation: 'concept-contrast',
    source: '本课把长方形定义为四个角都是直角的四边形，正方形定义为四个角都是直角且四边相等的四边形。正方形满足长方形的全部条件，因此正方形一定是长方形。长为3、宽为2的长方形四角是直角，但四边不全相等，故它不是正方形；因此长方形不一定是正方形。',
    slide: ['长方形：四个角都是直角的四边形', '正方形：四个角都是直角，且四边相等的四边形'],
    speech: [
      '两条定义已经在屏幕上。容易出错的是能不能把包含方向反过来，我们用条件一步步检验。',
      '先写共同条件：都是四边形，四个角都是直角。',
      '正方形还要求四边相等。它已经满足长方形的全部条件，所以正方形一定是长方形。',
      '反过来检查一个长三宽二的长方形。它的四个角都是直角，但四边不全相等。',
      '这个反例满足长方形条件却不满足正方形条件。因此长方形不一定是正方形。',
      '回到两条定义。判断包含关系要检查全部必要条件，不能只看共同特征。',
    ],
    requiredSourceFacts: ['3', '2'],
  },
  {
    id: 'code-evolution', title: '累加为什么必须保留旧值', representation: 'code-evolution',
    source: 'Python代码 total=0; for value in [2,3]: total=total+value。第一轮旧 total=0，value=2，新 total=2；第二轮旧 total=2，value=3，新 total=5。若把循环体误写为 total=value，第二轮会覆盖旧值，最终得到3，不是总和5。赋值号右边先求值，再把结果写入左边变量。',
    slide: ['total = 0\nfor value in [2, 3]:\n    total = total + value', '赋值右边先求值，再写入左边变量'],
    speech: [
      '先读这段累加代码。难点是第二次赋值时旧的total有没有参与，我们把变量的变化写下来。',
      '开始时total是零，列表中依次有二和三。',
      '第一轮value是二，右边先计算旧值零加二，再把结果二写回total。',
      '第二轮value是三，这时旧total已经是二，所以先算二加三，再写回五。',
      '如果把循环体改成total等于value，第二轮只会把三写进去，旧值二就被覆盖，结果不是总和五。',
      '回到原代码。累加保留旧值，再加入当前值；直接赋值只会留下当前值。',
    ],
    requiredSourceFacts: ['total', 'value', '5'],
  },
  {
    id: 'structure', title: '两级目录中的相对路径', representation: 'structure',
    source: '文件树为 project 下有 index.html 和 assets 目录；assets 内有 logo.svg 和 icons 目录；icons 内有 search.svg。从 project/index.html 引用 search.svg，相对路径是 assets/icons/search.svg。从 assets/logo.svg 所在目录定位 search.svg，路径是 icons/search.svg。相对路径以当前文件所在目录为起点，每个斜杠进入下一层目录，不把同级文件连成先后步骤。',
    slide: ['相对路径从当前文件所在目录出发', '每个 / 表示进入下一层目录'],
    speech: [
      '相对路径容易错在起点和层级，我们在白板上把文件之间的真实包含关系展开。',
      '先写project目录，它下面有index.html和assets两个同级项目。',
      '展开assets，里面有logo.svg和icons；再展开icons，里面是search.svg。',
      '从index.html所在的project目录出发，先进入assets，再进入icons，最后找到search.svg，因此路径是assets斜杠icons斜杠search.svg。',
      '如果起点变成logo.svg所在的assets目录，就只需进入icons再找search.svg，路径是icons斜杠search.svg。',
      '回到幻灯片。相同目标可以有不同相对路径，因为出发目录不同。',
    ],
    requiredSourceFacts: ['assets', 'icons', 'search.svg'],
  },
  {
    id: 'agenda-negative', title: '本节课的安排', representation: undefined,
    source: '本节课依次学习等式性质、解一元一次方程、代回检验。当前页面只是展示目录，不讲解概念难点或推理过程。',
    slide: ['本节安排', '一、等式性质', '二、解一元一次方程', '三、代回检验'],
    speech: ['这页是本节课的安排。我们先学习等式性质，再解一元一次方程，最后练习代回检验。请看屏幕上的三个部分，接下来进入第一部分。'],
    requiredSourceFacts: [],
  },
  {
    id: 'summary-negative', title: '解方程的小结', representation: undefined,
    source: '已经完成教学，本页复述三个现有结论：对两边做相同运算；让未知数单独留在一边；把结果代回原方程检验。本页没有新的例题或推导。',
    slide: ['解方程的小结', '两边做相同运算', '让未知数单独留在一边', '代回原方程检验'],
    speech: ['最后看屏幕上的小结。解方程时，两边做相同运算，让未知数单独留在一边，再把结果代回原方程检验。请用这三个要点检查刚才的练习。'],
    requiredSourceFacts: [],
  },
] as const;

export function whiteboardReasoningFixture(fixture: typeof WHITEBOARD_REASONING_FIXTURES[number]): {
  outline: SceneOutline; content: GeneratedSlideContent; narration: NarrationModuleOutput; teachingSourceContext: string;
} {
  const pageId = `isolated-whiteboard-${fixture.id}`;
  return {
    outline: { id: pageId, type: 'slide', title: fixture.title, order: 0,
      description: fixture.source, keyPoints: [...fixture.slide],
      teachingObjective: fixture.representation ? `理解${fixture.title}，能解释每一步的依据。` : '了解已显示的课程安排或小结。' },
    content: { elements: fixture.slide.map((text, index) => ({ id: `${pageId}:ppt-${index}`, type: 'text',
      left: 60, top: 50 + index * 110, width: 880, height: 90, rotate: 0,
      content: `<p>${text.replaceAll('\n', '<br>')}</p>`, defaultFontName: 'Noto Sans SC', defaultColor: '#243447' })) },
    narration: { pageId, segments: fixture.speech.map((text, index) => ({ id: `${pageId}:speech-${index}`, pageId,
      text, semanticIds: [`${pageId}:explanation`] })) },
    teachingSourceContext: fixture.source,
  };
}
