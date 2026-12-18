// Only the validated pair is included in the web bundle. npm's "private" flag
// controls publishing packages, not the visibility of their GitHub repository.
type GitHubRepository = { full_name: string; visibility: string };

export function projectLinks(
    { repository, funding }: { repository: { url: string }; funding: { url: string } },
    source?: GitHubRepository,
) {
    const ownerAndName = /^https:\/\/github\.com\/([\w-]+\/[\w-][\w.-]*)$/.exec(repository.url)?.[1];
    if (!ownerAndName || (source && (source.visibility !== 'public' || source.full_name !== ownerAndName))) {
        return null;
    }

    return {
        repository: repository.url,
        donation: /^https:\/\/nowpayments\.io\/donation\/[\w-]+$/.test(funding.url) ? funding.url : null,
    };
}
