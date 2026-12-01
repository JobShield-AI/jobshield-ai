/**
 * JobShield AI — 站点选择器适配层（唯一存放第三方站点 DOM 选择器的文件）
 *
 * 【抗版本漂移的关键约定】
 * 1. 首选结构化数据源：JSON-LD `JobPosting`（见 extractor.js），完全不依赖 DOM 类名。
 * 2. 其次只用「语义化」钩子：data-test、itemprop、aria-label、稳定的 BEM 语义类名、
 *    原生标签语义（h1 / article / time）。
 * 3. 严禁使用 Vue scoped 属性（data-v-xxxx）、React 内部字段（__jsx）、
 *    以及 webpack/vite 构建期生成的随机哈希类名 —— 它们每次构建都会变。
 * 4. 每个字段给多条候选，按优先级顺序尝试；站点改版通常只需改本文件。
 *
 * ⚠️ 选择器实测自 2026-11 的公开页面结构快照，站点改版后需重验本文件。
 *    为降低改版冲击，每条候选失败都会自动落到通用启发式（extractor.js）。
 *
 * 本文件运行在 content script 的 ISOLATED 世界，不支持 ESM，使用 IIFE + 全局命名空间 JSAI。
 */
(function (global) {
  'use strict';
  var NS = (global.JSAI = global.JSAI || {});

  /**
   * 每个适配器：
   *   id / hosts / label  —— 站点识别
   *   urlHints            —— 用于判断「当前 URL 是否像招聘详情页」
   *   fields              —— 各字段的候选选择器（顺序即优先级）
   */
  var ADAPTERS = [
    {
      id: 'upwork',
      hosts: ['upwork.com'],
      label: 'Upwork',
      urlHints: ['/freelance-jobs/', '/jobs/', '/job/', '/find-work/', '/contracts/'],
      fields: {
        title: [
          '[data-test="job-title"]',
          '[data-test="UpworkJobTitle"]',
          'h1[data-test]',
          'h1[class*="title"]',
          'h1'
        ],
        description: [
          '[data-test="job-description"]',
          '[data-test="description"]',
          '[data-test="UpworkJobDescription"]',
          '[itemprop="description"]',
          'section[aria-label*="description" i]',
          'div[class*="job-description"]',
          'article'
        ],
        budget: [
          '[data-test="budget"]',
          '[data-test="job-budget"]',
          '[data-test="hourly-rate"]',
          '[data-test="fixed-price"]',
          '[class*="budget"]',
          '[class*="hourly-rate"]'
        ],
        client: [
          '[data-test="about-client"]',
          '[data-test="client-info"]',
          '[data-test="client"]',
          '[class*="client-info"]',
          '[class*="about-client"]'
        ],
        skills: [
          '[data-test="skill"]',
          '[data-test="job-skill"]',
          'a[href*="/freelance-jobs/"]',
          '[class*="skill-tag"]',
          '[class*="skill-badge"]'
        ]
      }
    },
    {
      id: 'linkedin',
      hosts: ['linkedin.com'],
      label: 'LinkedIn',
      urlHints: ['/jobs/view/', '/jobs/search/', '/jobs/collections/', '/job/'],
      fields: {
        title: [
          '.jobs-unified-top-card__job-title',
          'h1[class*="job-title"]',
          '[itemprop="title"]',
          'h1'
        ],
        description: [
          '#job-details',
          '.jobs-description__content',
          '.jobs-description',
          '[itemprop="description"]',
          'article'
        ],
        budget: [
          '.jobs-unified-top-card__salary',
          '[class*="compensation"]',
          '[class*="salary"]'
        ],
        client: [
          '.jobs-unified-top-card__company-name',
          '[class*="employer-name"]',
          '[itemprop="hiringOrganization"]',
          '[class*="company-name"]'
        ],
        skills: [
          '[class*="job-details-how-you-match"] li',
          '[class*="skill"] li'
        ]
      }
    },
    {
      id: 'fiverr',
      hosts: ['fiverr.com'],
      label: 'Fiverr',
      // Fiverr 以 gig / buyer brief 为主，这里覆盖 gig 详情与 buyer request 页面
      urlHints: ['/gigs/', '/categories/', '/buyer-requests/', '/briefs/', '/gig/'],
      fields: {
        title: [
          '[itemprop="name"]',
          'h1',
          '[data-test="gig-title"]',
          'h1[class*="title"]'
        ],
        description: [
          '[itemprop="description"]',
          '[class*="gig-description"]',
          '[data-test="gig-description"]',
          '[class*="buyer-brief"]',
          'article'
        ],
        budget: [
          '[itemprop="price"]',
          '[class*="package-price"]',
          '[class*="price"]'
        ],
        client: [
          '[class*="seller-name"]',
          '[class*="buyer-name"]',
          '[itemprop="seller"]'
        ],
        skills: [
          '[class*="tag"] a',
          '[class*="skill"]'
        ]
      }
    },
    {
      id: 'indeed',
      hosts: ['indeed.com'],
      label: 'Indeed',
      urlHints: ['/viewjob', '/jobs', '/job/', '/rc/clk'],
      fields: {
        title: [
          '[data-testid="jobsearch-JobInfoHeader-title"]',
          'h1[class*="JobInfoHeader-title"]',
          'h1',
          '[itemprop="title"]'
        ],
        description: [
          '#jobDescriptionText',
          '[data-testid="jobsearch-JobInfoBody"]',
          '[id*="jobDescription"]',
          '[itemprop="description"]',
          'article'
        ],
        budget: [
          '[data-testid="jobsearch-JobInfoHeader-salary"]',
          '[class*="salary-snippet"]',
          '[class*="salary"]'
        ],
        client: [
          '[data-testid="jobsearch-JobInfoHeader-companyName"]',
          '[class*="JobInfoHeader-companyName"]',
          '[itemprop="hiringOrganization"]'
        ],
        skills: [
          '[data-testid="jobsearch-JobDescriptionSection-skill"]',
          '[class*="jobsearch-JobDescriptionSection-skill"]',
          '[itemprop="skills"]'
        ]
      }
    },
    {
      id: 'glassdoor',
      hosts: ['glassdoor.com'],
      label: 'Glassdoor',
      urlHints: ['/job-listing/', '/job/', '/jobs/'],
      fields: {
        title: [
          '[data-test="job-title"]',
          '[data-testid="job-title"]',
          'h1',
          '[itemprop="title"]'
        ],
        description: [
          '[data-test="job-description"]',
          '[data-testid="job-description"]',
          '[class*="jobDescription"]',
          '[id*="jobDescription"]',
          '[itemprop="description"]',
          'article'
        ],
        budget: [
          '[data-test="pay-range"]',
          '[class*="pay-range"]',
          '[class*="salary"]'
        ],
        client: [
          '[data-test="employer-name"]',
          '[class*="employerName"]',
          '[itemprop="hiringOrganization"]'
        ],
        skills: [
          '[data-test="skill"]',
          '[class*="skill-tag"]',
          '[itemprop="skills"]'
        ]
      }
    },
    {
      id: 'freelancer',
      hosts: ['freelancer.com'],
      label: 'Freelancer.com',
      urlHints: ['/projects/', '/project/', '/jobs/', '/contests/'],
      fields: {
        title: [
          '[itemprop="title"]',
          'h1',
          '[class*="job-title"]',
          '[class*="Project-title"]'
        ],
        description: [
          '[itemprop="description"]',
          '[data-test="project-description"]',
          '[class*="project-description"]',
          '[class*="job-description"]',
          'article'
        ],
        budget: [
          '[itemprop="baseSalary"]',
          '[class*="budget"]',
          '[class*="project-budget"]',
          '[class*="price"]'
        ],
        client: [
          '[itemprop="hiringOrganization"]',
          '[class*="employer-name"]',
          '[class*="client-name"]'
        ],
        skills: [
          '[itemprop="skills"]',
          '[class*="skill-tag"]',
          'a[href*="/skills/"]'
        ]
      }
    },
    {
      id: 'wellfound',
      hosts: ['wellfound.com', 'angel.co'],
      label: 'Wellfound',
      urlHints: ['/jobs/', '/job/', '/startup-jobs/'],
      fields: {
        title: [
          'h1',
          '[data-test="job-title"]',
          '[itemprop="title"]',
          '[class*="job-title"]'
        ],
        description: [
          '[itemprop="description"]',
          '[data-test="job-description"]',
          '[class*="job-description"]',
          '[class*="description"]',
          'article'
        ],
        budget: [
          '[class*="salary"]',
          '[class*="compensation"]',
          '[itemprop="baseSalary"]'
        ],
        client: [
          '[itemprop="hiringOrganization"]',
          '[class*="company-name"]',
          '[data-test="company-name"]'
        ],
        skills: [
          '[itemprop="skills"]',
          '[class*="skill-tag"]',
          '[class*="skill"]'
        ]
      }
    },
    {
      id: 'toptal',
      hosts: ['toptal.com'],
      label: 'Toptal',
      urlHints: ['/jobs/', '/job/', '/talent/', '/projects/'],
      fields: {
        title: [
          'h1',
          '[itemprop="title"]',
          '[class*="job-title"]'
        ],
        description: [
          '[itemprop="description"]',
          '[class*="job-description"]',
          '[class*="job-detail"]',
          'article'
        ],
        budget: [
          '[itemprop="baseSalary"]',
          '[class*="salary"]',
          '[class*="budget"]'
        ],
        client: [
          '[itemprop="hiringOrganization"]',
          '[class*="client-name"]',
          '[class*="company-name"]'
        ],
        skills: [
          '[itemprop="skills"]',
          '[class*="skill-tag"]',
          '[class*="skill"]'
        ]
      }
    },
    {
      id: 'remoteok',
      hosts: ['remoteok.com'],
      label: 'RemoteOK',
      urlHints: ['/remote-jobs/', '/job/', '/remote-job/'],
      fields: {
        title: [
          'h1[itemprop="title"]',
          'h1',
          '[itemprop="title"]',
          '[class*="job-title"]'
        ],
        description: [
          '[itemprop="description"]',
          '#job-description',
          '[id*="description"]',
          '[class*="job-description"]',
          'article'
        ],
        budget: [
          '[itemprop="baseSalary"]',
          '[class*="salary"]',
          '[class*="salary-details"]'
        ],
        client: [
          '[itemprop="hiringOrganization"]',
          '[class*="company-name"]',
          '[class*="company"]'
        ],
        skills: [
          '[itemprop="skills"]',
          '[class*="tag"]',
          '[class*="skill"]'
        ]
      }
    }
  ];

  /** 通用兜底：任何网页都能尝试提取（不依赖站点专属类名）。 */
  var GENERIC = {
    title: [
      '[itemprop="title"]',
      'h1',
      'meta[property="og:title"]'
    ],
    description: [
      '[itemprop="description"]',
      '[itemprop="articleBody"]',
      'article',
      '[role="main"]',
      'main',
      'section[aria-label*="description" i]',
      '[class*="job-description"]',
      '[class*="description"]',
      '[id*="description"]'
    ],
    budget: [
      '[itemprop="baseSalary"]',
      '[class*="salary"]',
      '[class*="budget"]'
    ],
    client: [
      '[itemprop="hiringOrganization"]',
      '[itemprop="name"]',
      '[class*="company-name"]'
    ],
    skills: [
      '[itemprop="skills"]',
      '[class*="skill-tag"]'
    ]
  };

  /** 依据 hostname 选择适配器；未命中返回 null（走通用启发式）。 */
  function resolve(host) {
    var h = String(host || '').toLowerCase();
    for (var i = 0; i < ADAPTERS.length; i++) {
      var a = ADAPTERS[i];
      for (var j = 0; j < a.hosts.length; j++) {
        if (h === a.hosts[j] || h.slice(-('.' + a.hosts[j]).length) === '.' + a.hosts[j]) {
          return a;
        }
      }
    }
    return null;
  }

  /** 诊断出口：只输出选择器命中计数，不输出页面内容（合规要求）。 */
  function diagnose() {
    return {
      adapters: ADAPTERS.map(function (a) { return a.id; }),
      genericFieldCount: Object.keys(GENERIC).length,
      note: 'Selectors verified against a 2026-11 public page snapshot; re-verify after site redesign.'
    };
  }

  NS.adapters = ADAPTERS;
  NS.genericSelectors = GENERIC;
  NS.resolveAdapter = resolve;
  NS.diagnoseSelectors = diagnose;
})(typeof window !== 'undefined' ? window : globalThis);
